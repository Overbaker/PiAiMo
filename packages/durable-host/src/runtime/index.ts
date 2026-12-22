// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { guardCommitObserver } from './projection.js';
import type { ExecutionEnv } from '@earendil-works/pi-durable/env';
import type { HostApi } from '@aimo/host-api';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { defineExtension, type Extension, type Harness, type Registry, type HarnessOptions } from '@earendil-works/pi-durable';
import type { DurableHostOptions } from '../bootstrap.js';
import { openExecutionHost } from './bootstrap.js';
import { ExecutionReceiptRuntime, type ReceiptRuntimeOptions, type RuntimeGate } from './receipts.js';
import { hostRuntimeEnvironment } from './environment.js';
import { createHostExecutionTracker, type TrackerPorts } from './tracker.js';

export * from './bootstrap.js';
export * from './documents.js';
export * from './environment.js';
export * from './receipts.js';
export * from './tracker.js';

export interface MountedExecutionHost {
  host: HostApi<ExecutionEnv>;
  gate: RuntimeGate;
  bindReceipts?(receipts: ExecutionReceiptRuntime): void;
  start(): Promise<void>;
  close(): Promise<void>;
}
export type RuntimeTracker = ReturnType<typeof createHostExecutionTracker>;
export interface ExecutionRuntimeOptions extends Omit<DurableHostOptions, 'extensions'> {
  extensions(host: HostApi): readonly Extension[];
  mount(harness: Harness, tracker: RuntimeTracker, storage: ExecutionRuntime['storage']): MountedExecutionHost;
  conversationId: ReceiptRuntimeOptions['conversationId'];
  onReceipt?: ReceiptRuntimeOptions['onReceipt'];
  onStop?: ReceiptRuntimeOptions['onStop'];
  writeContext?: ReceiptRuntimeOptions['writeContext'];
  onError(error: unknown): void;
  /** Fatal Storage/Session failure: stop this owner; never retry the rejected callback. */
  onSessionFailed?(error: unknown): void;
  env?: HarnessOptions['env'];
}

export interface ExecutionRuntime {
  storage: Awaited<ReturnType<typeof import('../storage.js').openDurableStorage>>;
  harness: Harness;
  registry: Registry;
  host: HostApi<ExecutionEnv>;
  tracker: RuntimeTracker;
  receipts: ExecutionReceiptRuntime;
  stop(context: Parameters<ExecutionReceiptRuntime['stop']>[0]): Promise<void>;
  close(): Promise<void>;
}

export async function startExecutionRuntime(options: ExecutionRuntimeOptions): Promise<ExecutionRuntime> {
  let mounted: MountedExecutionHost | undefined;
  let resolvePorts!: (ports: TrackerPorts) => void;
  let rejectPorts!: (error: unknown) => void;
  const ready = new Promise<TrackerPorts>((resolve, reject) => { resolvePorts = resolve; rejectPorts = reject; });
  void ready.catch(() => {});
  const tracker = createHostExecutionTracker(() => ready);
  const host = new Proxy({} as HostApi<ExecutionEnv>, {
    get(_target, service: keyof HostApi) {
      if (service === 'environment') return (...args: Parameters<HostApi['environment']>) => {
        if (!mounted) throw new Error('Execution host is not mounted.');
        return mounted.host.environment(...args);
      };
      return new Proxy({}, { get(_service, method: string) {
        return (...args: unknown[]) => {
          if (!mounted) throw new Error('Execution host is not mounted.');
          const target = mounted.host[service] as unknown as Record<string, (...args: unknown[]) => unknown>;
          return target[method]!.apply(target, args);
        };
      } });
    },
  });
  const opened = await openExecutionHost({ ...options, env: options.env ?? hostRuntimeEnvironment(() => host), onReport: report => {
    // Ordinary task/listener reports do not make the shared Session unusable.
    if (report.kind === 'storage_failed') options.onSessionFailed?.(report.error);
    options.onError(report.error);
  },
    extensions: [...options.extensions(host), defineExtension({ name: 'aimo-runtime', tasks: [tracker] })],
  });
  try {
    mounted = options.mount(opened.harness, tracker, opened.storage);
    const receipts = new ExecutionReceiptRuntime({ harness: opened.harness, host: mounted.host,
      gate: mounted.gate, conversationId: options.conversationId, onReceipt: options.onReceipt, onStop: options.onStop, writeContext: options.writeContext });
    mounted.bindReceipts?.(receipts);
    await mounted.start();
    await receipts.recover();
    resolvePorts({ host: mounted.host, receipts });
    opened.harness.resume();
    let statusUpdates = Promise.resolve();
    const unsubscribe = opened.harness.observeCommits({ advance: guardCommitObserver(opened.harness, (publication, _context, report) => {
      const ended = publication.changes.filter(change => change.type === 'task' && change.value.kind === 'pi.generation'
        && change.value.state.status === 'terminal');
      const placed = publication.changes.filter(change => change.type === 'submission' && change.value.type === 'input'
        && change.value.status === 'placed');
      if (ended.length || placed.length) {
        statusUpdates = statusUpdates.then(async () => {
          for (const change of placed) {
            if (change.type !== 'submission') continue;
            const identity = await receipts.identity(change.value.conversationId);
            // Submission already applies user_input. Placement may be observed after a tool
            // opens a blocking question, so it must never reset waiting_input to answering.
            await receipts.transition(identity, 'receipt_input_placed');
            await receipts.recoverConversation(identity);
          }
          for (const change of ended) {
            if (change.type !== 'task') continue;
            const identity = await receipts.identity(change.value.conversationId);
            const outcome = change.value.state.status === 'terminal' ? change.value.state.outcome : undefined;
            const error = outcome?.status === 'failed' || outcome?.status === 'faulted' ? outcome.error.message : undefined;
            await receipts.transition(identity, error ? 'provider_failed' : 'run_ended', error);
          }
        }).catch(report);
      }
    }, options.onError), end() {} });
    let closing: Promise<void> | undefined;
    return { storage: opened.storage, harness: opened.harness, registry: opened.registry, host: mounted.host, tracker, receipts,
      stop: (context: Parameters<ExecutionReceiptRuntime['stop']>[0]) => receipts.stop(context),
      close() {
        return closing ??= (async () => {
          unsubscribe.detach();
          try { await statusUpdates; }
          finally { try { await mounted!.close(); } finally { await opened.close(); } }
        })();
      },
    };
  } catch (error) {
    rejectPorts(error);
    try { await mounted?.close(); } finally { await opened.close(); }
    throw error;
  }
}

export * from './links.js';
export * from './projection.js';
export * from './interactions.js';
export * from './conversations.js';
export * from './task-bindings.js';
export * from './compaction.js';

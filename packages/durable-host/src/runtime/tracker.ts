// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ExecutionReceipt, HostApi } from '@aimo/host-api';
import { defineTask } from '@earendil-works/pi-durable';
import type { ExecutionReceiptRuntime } from './receipts.js';

export type HostExecutionTrackerInput = { executionId: string; tenant: string; projectId: string; conversationId: string };
export type HostExecutionTrackerState = { phase: 'await' } | { phase: 'report'; receipt: ExecutionReceipt; settlementRevision: number };
export interface TrackerPorts { host: HostApi; receipts: ExecutionReceiptRuntime }

export function createHostExecutionTracker(ports: () => Promise<TrackerPorts>) {
  return defineTask<HostExecutionTrackerInput, HostExecutionTrackerState, null>({
    name: 'aimo.host-execution', version: 1, initial: () => ({ phase: 'await' }),
    phases: {
      async await(task, runtime, context) {
        const { host, receipts } = await ports();
        const identity = await receipts.identity(runtime.conversationId);
        if (identity.tenant !== task.input.tenant || identity.projectId !== task.input.projectId
          || identity.conversationId !== task.input.conversationId) throw new Error('Tracker identity conflicts with its conversation.');
        const bound = { ...identity, signal: runtime.signal };
        for (;;) {
          const wait = await host.executions.wait(bound, [task.input.executionId], 'all');
          if (!wait.ok) { runtime.report(new Error(wait.error.message)); return runtime.sleepUntil(runtime.now() + 1000, task.state.checkpoint, context); }
          const execution = await host.executions.get(bound, task.input.executionId);
          if (!execution.ok || !execution.value.receipt || execution.value.settlementRevision === undefined) {
            return runtime.sleepUntil(runtime.now() + 1000, task.state.checkpoint, context);
          }
          await runtime.commit(() => ({ status: 'running', checkpoint: { phase: 'report',
            receipt: execution.value.receipt!, settlementRevision: execution.value.settlementRevision! } }), context);
          return;
        }
      },
      async report(task, runtime, context) {
        const { receipts } = await ports();
        const identity = await receipts.identity(runtime.conversationId);
        for (;;) {
          try { await receipts.deliver(identity, task.input.executionId, task.state.checkpoint.settlementRevision, task.state.checkpoint.receipt); break; }
          catch (error) {
            if (runtime.signal.aborted) throw error;
            runtime.report(error); return runtime.sleepUntil(runtime.now() + 1000, task.state.checkpoint, context);
          }
        }
        await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: null } }), context);
      },
    },
    async abort(_task, runtime, context) {
      await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context);
    },
  });
}

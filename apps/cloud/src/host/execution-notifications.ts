// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { ExecutionResult } from '@aimo/contracts';
import type { ExecutionRecord } from '../records.js';
import type { Store } from '../store.js';
import { executionResolved, executionUnresolved } from './execution-resolution.js';

export type SettlementWait = (executionId: string, signal?: AbortSignal) => Promise<ExecutionResult>;

export function createSettlementWait(store: Pick<Store, 'get' | 'events'>): SettlementWait {
  return (executionId, signal) => new Promise((resolve, reject) => {
    const initial = store.get<ExecutionRecord>('execution', executionId);
    if (!initial) { reject(new Error('Execution is missing.')); return; }
    const conversationId = initial.submit.conversationId;
    const close = () => {
      clearInterval(timer); store.events.off(conversationId, changed); signal?.removeEventListener('abort', aborted);
    };
    const aborted = () => { close(); reject(signal?.reason ?? new Error('Settlement wait aborted.')); };
    const changed = () => {
      const record = store.get<ExecutionRecord>('execution', executionId);
      if (record && (executionResolved(record.snapshot) || executionUnresolved(record.snapshot, record.submit.deadlineUtc))) {
        close(); resolve({ report: null, sourceEvidence: 'unresolved', ...record.result, snapshot: record.snapshot });
      }
    };
    const timer = setInterval(changed, 1000);
    timer.unref();
    store.events.on(conversationId, changed);
    signal?.addEventListener('abort', aborted, { once: true });
    if (signal?.aborted) aborted(); else changed();
  });
}

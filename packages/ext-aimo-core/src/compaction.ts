// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { CompactionTask, hook, type AgentChange, type CompactionHooks, type HookRegistration } from '@earendil-works/pi-durable';

export interface CompactionResolution {
  role: string; provider: string; id: string; configRevision: string;
  thinkingLevel?: NonNullable<AgentChange['thinkingLevel']>;
  contextWindow?: number;
}
export type CompactionSummaryInput = Parameters<CompactionHooks['beforeCompact']>[0] & {
  signal: AbortSignal;
  resolution?: CompactionResolution;
};
export interface CompactionHookOptions {
  modelAvailable?: boolean;
  timeoutMs?: number;
  retryMs?: number;
  role?: CompactionResolution;
}
const waitForRetry = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const abort = () => { clearTimeout(timer); reject(signal?.reason ?? new Error('Compaction invocation ended.')); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
});

export function createCompactionHook(summarize: (input: CompactionSummaryInput) => Promise<string>, options: CompactionHookOptions = {}): HookRegistration {
  const timeoutMs = Math.min(options.timeoutMs ?? 180_000, 180_000);
  const retryMs = Math.min(options.retryMs ?? 1_000, 30_000);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError('timeoutMs must be positive and finite');
  if (!Number.isFinite(retryMs) || retryMs <= 0) throw new RangeError('retryMs must be positive and finite');
  return hook(CompactionTask, {
    async beforeCompact(input, api, context) {
      const taskSignal = context.abortSignal;
      taskSignal?.throwIfAborted();
      let resolution: CompactionResolution | undefined;
      if (options.role) {
        const { role, provider, id, configRevision, thinkingLevel, contextWindow } = options.role;
        for (;;) {
          try {
            resolution = await api.memo('aimo.model-role', { role, provider, id, configRevision,
              ...(thinkingLevel === undefined ? {} : { thinkingLevel }), ...(contextWindow === undefined ? {} : { contextWindow }) }, context);
            break;
          } catch { taskSignal?.throwIfAborted(); await waitForRetry(retryMs, taskSignal); }
        }
      }
      for (;;) {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | undefined;
        const onAbort = () => controller.abort(taskSignal?.reason);
        const cancelled = new Promise<never>((_resolve, reject) => {
          controller.signal.addEventListener('abort', () => reject(controller.signal.reason ?? new Error('Compaction summary aborted.')), { once: true });
          taskSignal?.addEventListener('abort', onAbort, { once: true });
          timer = setTimeout(() => controller.abort(new Error('Compaction summary timed out.')), timeoutMs);
          if (taskSignal?.aborted) onAbort();
        });
        try {
          if (options.modelAvailable === false) throw new Error('Compaction model is unavailable.');
          const summary = await Promise.race([Promise.resolve().then(() => summarize({ ...input, signal: controller.signal, resolution })), cancelled]);
          taskSignal?.throwIfAborted();
          if (typeof summary !== 'string' || !summary.trim()) throw new Error('Compaction model returned no summary.');
          return { summary };
        } catch {
          taskSignal?.throwIfAborted();
          try { await api.memo('aimo.compaction-failure', { reason: 'compaction_model_unavailable', ...(resolution ? { ...resolution } : {}) }, context); }
          catch { taskSignal?.throwIfAborted(); }
        } finally {
          clearTimeout(timer);
          taskSignal?.removeEventListener('abort', onAbort);
        }
        await waitForRetry(retryMs, taskSignal);
      }
    },
  });
}

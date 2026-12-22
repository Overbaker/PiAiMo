// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { HostApi } from '@aimo/host-api';
import { defineTask } from '@earendil-works/pi-durable';
import { AdvisoryDoc, ReviewObligationsDoc, type AdvisoryItem } from './documents.js';
import { decide } from './decisions.js';
import { advisoryContext, evidenceCurrent, sameBasis } from './evidence.js';

export function createReviewTask(host: HostApi) {
  return defineTask<{ requestId: string }, { phase: 'review' }, { requestId: string }>({
    name: 'aimo.advisory.review', version: 1, initial: () => ({ phase: 'review' }),
    phases: {
      async review(task, runtime, context) {
        const item = (await runtime.snapshot(AdvisoryDoc, runtime.conversationId, context))?.items[task.input.requestId];
        if (!item) throw new Error('Advisory request is missing.');
        let trace = item.trace;
        if (!trace) {
          const started = Date.now();
          const controller = new AbortController();
          const signal = AbortSignal.any([runtime.signal, controller.signal]);
          let timer: ReturnType<typeof setTimeout> | undefined;
          const prepare = async () => {
            const images: NonNullable<Parameters<typeof runtime.models.classify>[1]['images']> = [];
            let candidate: AdvisoryItem = item;
            if (!(await runtime.agent(context)).extensions.some(extension => extension.name === 'advisory-sidecar')) candidate = { ...item, model: null };
            if (candidate.model && item.role === 'visualReview') {
              const bound = { ...await advisoryContext(runtime, context), signal };
              if (!await evidenceCurrent(host, bound, item)) candidate = { ...item, model: null };
              else for (const ref of item.evidence) {
                signal.throwIfAborted();
                const result = await host.artifacts.read(bound, { path: `/aimo/artifacts/${encodeURIComponent(ref.artifactId)}/${ref.version}`, callId: `review:${runtime.taskId}`, reader: 'worker' });
                if (!result.ok) { candidate = { ...item, model: null }; break; }
                images.push(...result.value.content.filter(block => block.type === 'image'));
              }
              if (!images.length || images.length > 4 || images.reduce((sum, image) => sum + image.data.length, 0) > 4_000_000) candidate = { ...item, model: null };
            }
            signal.throwIfAborted();
            return decide(runtime.models, { ...candidate, timeoutMs: Math.max(1, item.timeoutMs - (Date.now() - started)) }, signal, images);
          };
          try {
            const result = await Promise.race([prepare(), new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), item.timeoutMs); })]);
            trace = result === 'timeout' ? { ...await decide(runtime.models, { ...item, model: null }, signal), reason: 'timeout', latencyMs: Date.now() - started } : result;
          } catch {
            trace = { ...await decide(runtime.models, { ...item, model: null }, signal), reason: 'gate_failed', latencyMs: Date.now() - started };
          } finally { if (timer) clearTimeout(timer); controller.abort(); }

        }
        const outcome = trace;
        await runtime.commit(async tx => {
          const items = await tx.doc(AdvisoryDoc, runtime.conversationId);
          const current = items.items[item.requestId];
          if (current && !current.trace) {
            current.trace = outcome;
            current.status = outcome.fallback ? 'unknown' : 'done';
            if (current.obligationId) {
              const obligation = (await tx.doc(ReviewObligationsDoc, runtime.conversationId)).obligations[current.obligationId];
              if (obligation && obligation.requestId === item.requestId && sameBasis(obligation.basis, item.basis)) {
                obligation.status = current.status;
                obligation.verdict = outcome.fallback || outcome.confidence === null ? null
                  : { basis: item.basis, requestId: item.requestId, option: outcome.option, confidence: outcome.confidence, at: outcome.at };
              }
            }
          }
          return { status: 'terminal', outcome: { status: 'completed', result: { requestId: item.requestId } } };
        }, context);
      },
    },
    async abort(task, runtime, context) {
      const before = (await runtime.snapshot(AdvisoryDoc, runtime.conversationId, context))?.items[task.input.requestId];
      const trace = before ? { ...await decide(runtime.models, { ...before, model: null }, runtime.signal), reason: 'gate_failed' as const } : null;
      await runtime.commit(async tx => {
        const item = (await tx.doc(AdvisoryDoc, runtime.conversationId)).items[task.input.requestId];
        if (item && !item.trace) {
          item.status = 'unknown';
          item.trace = trace;
          if (item.obligationId) {
            const obligation = (await tx.doc(ReviewObligationsDoc, runtime.conversationId)).obligations[item.obligationId];
            if (obligation?.requestId === item.requestId) { obligation.status = 'unknown'; obligation.verdict = null; }
          }
        }
        return { status: 'terminal', outcome: { status: 'aborted' } };
      }, context);
    },
  });
}

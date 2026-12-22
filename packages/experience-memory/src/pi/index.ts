// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { PiWorkerRunner } from '@aimo/agent-orchestrator/pi';
import type { PiWorkerOptions } from '@aimo/agent-orchestrator/pi';
import type { TaskRecord } from '@aimo/agent-orchestrator';
import type { ReviewPort, ReviewRequest, ReviewResult, Usage, Model } from '../contracts/index.js';
import { MemoryError, hash } from '../contracts/index.js';
import { CompletionReview } from '../adapters/index.js';

export interface PiReviewOptions {
  runtime: PiWorkerOptions['runtime']; cwd: string;
  thinkingLevel?: PiWorkerOptions['thinkingLevel'];
  responseModelObserver?: PiWorkerOptions['responseModelObserver'];
  observeResponseModel?: PiWorkerOptions['observeResponseModel'];
  onOutput?(text: string): void;
}
/** Optional low-level adapter. No Cloud service, business run, host tool or parent transcript. */
export class PiReview implements ReviewPort {
  constructor(private readonly options: PiReviewOptions) {}
  async review(request: ReviewRequest, signal: AbortSignal): Promise<ReviewResult> {
    const completion = new CompletionReview(async call => {
      const id = randomUUID(), scope = request.snapshot.events[0]?.scope;
      const task: TaskRecord = {
        id, batchId: request.jobId, submissionKey: id, payloadHash: hash(request.snapshot.digest),
        scope: { principalId: 'experience-memory', projectId: scope?.projectId ?? 'memory-maintenance', conversationId: 'learning:' + request.jobId, runId: request.jobId },
        input: { instruction: call.system + '\nReturn only valid JSON without markdown. Do not call tools.', inputRefs: [], purpose: 'Experience review' },
        requestedModel: call.model, resolvedModel: call.model, modelPolicyRevision: String(request.policy.revision),
        modelVerification: 'unverified', state: 'running', revision: 1, acceptance: 'pending', queuedAt: Date.now(),
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: null }, reservedTokens: request.policy.inputTokens + request.policy.outputTokens,
        priceIncomplete: true, steering: [],
      };
      let started = 0, received = false, knownPrice = true, observedModel: Model | undefined;
      const usage: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
      const runner = new PiWorkerRunner({ ...this.options, maxOutputTokens: call.maxOutputTokens, maxTurns: 2, graceTurns: 0,
        maxContextChars: request.policy.inputTokens + 8192,
        environment: async () => ({ cwd: this.options.cwd, publicationHash: 'experience-memory-v1', skills: [], tools: [], context: call.user }),
      });
      try {
        runner.validateModel(call.model);
        const output = await runner.run(task, signal, event => {
          if (event.type === 'model-start' && ++started > 1) throw new MemoryError('review_call_budget');
          if (event.type !== 'model-end') return;
          received = true;
          usage.input += event.usage.input; usage.output += event.usage.output; usage.cacheRead += event.usage.cacheRead; usage.cacheWrite += event.usage.cacheWrite;
          if (event.usage.cost === null) knownPrice = false; else usage.cost! += event.usage.cost;
          if (event.observedModel) observedModel = event.observedModel;
        }, () => {});
        if (!received || !knownPrice) usage.cost = null;
        if (observedModel && hash(observedModel) !== hash(call.model)) throw new MemoryError('model_mismatch');
        if (output.failureCode) throw new MemoryError(output.failureCode);
        this.options.onOutput?.(output.text);
        return { text: output.text, usage, ...(observedModel ? { observedModel } : {}) };
      } catch (error) {
        if (!received || !knownPrice) usage.cost = started ? null : 0;
        const code = error instanceof MemoryError ? error.code : (error as { code?: string }).code;
        throw Object.assign(new MemoryError(code === 'worker_model_unavailable' || code === 'worker_model_not_authenticated' ? 'model_unavailable' : code ?? 'pi_review_failed'), { usage, ...(observedModel ? { observedModel } : {}) });
      }
    });
    return completion.review(request, signal);
  }
}

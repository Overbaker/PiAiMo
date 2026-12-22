// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import type { AssistantMessage, AssistantMessageEvent, AssistantMessageEventStream } from '@earendil-works/pi-ai';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { classifyTransportFailure } from '../core/transport.js';
import type { TransportFailure } from '../core/transport.js';

type StreamFunction = AgentSession['agent']['streamFunction'];
/** What happened to one failed model request. `afterContent` failures cannot be re-sent without duplicating output. */
export interface TransportObservation { failure: TransportFailure; resumed: boolean; afterContent: boolean; attempt?: number; delayMs?: number }
export interface TransportResumePort {
  /**
   * Durably reserve one resume of this request's work package and return its delay, or undefined when none is left.
   * Called only for a transient failure that arrived before any content was streamed; the reservation is committed
   * before the delay starts, so a restart during the delay never grants the same resume twice.
   */
  reserve(failure: TransportFailure): { attempt: number; delayMs: number } | undefined;
  /** Every failed request, resumed or not. Failures here never change the request. */
  observe?(observation: TransportObservation): void;
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason); return; }
  const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
  const abort = () => { clearTimeout(timer); reject(signal!.reason); };
  signal?.addEventListener('abort', abort, { once: true });
});

/**
 * Resume a worker's model request after a transient transport failure, inside the same session.
 *
 * The request is re-sent with the identical context: nothing the worker already did (tool calls, host executions)
 * is replayed, and the failed attempt never reaches the transcript. Only a failure that arrived before any content
 * is resumed here — the `start` event is held back until the first content event, so a resumed request shows
 * exactly one message. A stream that cannot be constructed and an iterator that throws are failures like any
 * other: they are classified the same way, never thrown past the session. Failures after content, non-transient
 * failures, aborts and denied reservations are reported unchanged.
 */
export function withTransportResume(stream: StreamFunction, port: TransportResumePort, wait: (ms: number, signal?: AbortSignal) => Promise<void> = sleep): StreamFunction {
  return async (model, context, options) => {
    const failed = (error: unknown, partial?: AssistantMessage): AssistantMessage => ({
      ...(partial ?? { role: 'assistant', content: [], api: model.api, provider: model.provider, model: model.id,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, timestamp: Date.now() }),
      stopReason: options?.signal?.aborted ? 'aborted' : 'error', errorMessage: error instanceof Error ? error.message : String(error),
    } as AssistantMessage);
    const open = async (): Promise<AssistantMessageEventStream> => {
      try { return await stream(model, context, options); }
      catch (error) {
        const broken = createAssistantMessageEventStream(), message = failed(error);
        broken.push({ type: 'error', reason: message.stopReason === 'aborted' ? 'aborted' : 'error', error: message }); broken.end();
        return broken;
      }
    };
    let current = await open();
    const out = createAssistantMessageEventStream();
    void (async () => {
      let held: AssistantMessageEvent[] = [];
      let content = false;
      const flush = () => { for (const value of held) out.push(value); held = []; };
      for (;;) {
        let final: AssistantMessage | undefined, done = false;
        try {
          for await (const event of current) {
            if (event.type === 'start' && !content) { held.push(event); continue; }
            if (event.type === 'error') { final = event.error; held.push(event); break; }
            if (event.type !== 'done') content = true;
            flush(); out.push(event);
            if (event.type === 'done') { done = true; break; }
          }
        } catch (error) {
          // An iterator failure is a request failure: classified and resumed like a provider error.
          const partial = held.find((event): event is Extract<AssistantMessageEvent, { type: 'start' }> => event.type === 'start')?.partial;
          final = failed(error, partial);
          held.push({ type: 'error', reason: final.stopReason === 'aborted' ? 'aborted' : 'error', error: final });
        }
        if (done) return;
        if (!final) { flush(); out.end(); return; }
        const failure = classifyTransportFailure(final);
        const aborted = options?.signal?.aborted || final.stopReason === 'aborted';
        let grant: { attempt: number; delayMs: number } | undefined;
        if (!content && !aborted && failure.class === 'transient') {
          try { grant = port.reserve(failure); } catch { grant = undefined; }
        }
        try { port.observe?.({ failure, resumed: !!grant, afterContent: content, ...(grant ? grant : {}) }); } catch { /* Observation never changes the request. */ }
        if (!grant) { flush(); out.end(); return; }
        try { await wait(grant.delayMs, options?.signal); }
        catch { flush(); out.end(); return; }
        held = [];
        current = await open();
      }
    })();
    return out;
  };
}

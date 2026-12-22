// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { defineTask, type Tx, type Context } from '@aimo/durable-host';
import type { HostContext, JsonValue } from '@aimo/host-api';
import { parseFastCanvasPlan, type FastCanvasInput, type FastCanvasPlan } from '../canvas/fast-planner.js';

/** Admission owns this task in the existing Durable conversation, before ordinary generation starts. */
export type FastCanvasTaskInput = {
  identity: HostContext; runId: string; requestId: string; input: FastCanvasInput;
  model: { provider: string; id: string; configRevision: string; providerRouting?: { sort: 'latency' } };
  ordinaryInput?: JsonValue;
  /** New typed admission never escalates to unrestricted ordinary tools; absent on historical tasks. */
  canvasOnly?: boolean;
  allowedPlacementIds?: string[];
};
export type FastCanvasProviderAnswer = { text: string; model: string; usage: JsonValue; raw?: JsonValue };
type Answer = FastCanvasProviderAnswer;
type Phase = 'plan' | 'apply' | 'complete' | 'fallback';
type Checkpoint = { [P in Phase]: { phase: P; captured?: FastCanvasTaskInput; plan?: FastCanvasPlan; applied?: JsonValue; reason?: string } }[Phase];
type Result = { route: 'canvas' | 'ordinary'; applied?: JsonValue; reason?: string; model?: string; usage?: JsonValue };
export type FastCanvasTaskCall = { taskId: string; callId: string; commit?: (work: (tx: Tx) => Promise<void>, context?: Context) => Promise<void> };
export interface FastCanvasTaskPorts {
  /** Every phase checks cancellation/authorization; apply must recheck within its mutation transaction too. */
  active(input: FastCanvasTaskInput, signal: AbortSignal): Promise<boolean>;
  /** Capture after the outer canvas admission has bound the new run to its authorized area. */
  capture?(input: FastCanvasTaskInput, signal: AbortSignal): Promise<FastCanvasTaskInput | undefined>;
  /** One bounded cloud provider request using input.model, with raw output and usage retained unchanged. */
  plan(input: FastCanvasTaskInput, signal: AbortSignal, call: FastCanvasTaskCall): Promise<Answer>;
  record?(input: FastCanvasTaskInput, answer: Answer, call: FastCanvasTaskCall, signal: AbortSignal): Promise<void>;
  /** Same-transaction snapshot CAS + existing canvas port, idempotent under call.callId.
   * The adapter must read its durable effect receipt BEFORE CAS: completed replays return the receipt;
   * missing/unknown outcomes must be reconciled, never blindly repeated or turned into ordinary fallback.
   * Return defer only when no mutation occurred. suggested/applied canvas results are both successful receipts.
   */
  apply(input: FastCanvasTaskInput, plan: Extract<FastCanvasPlan, { status: 'planned' }>, call: FastCanvasTaskCall, signal: AbortSignal): Promise<{ status: 'applied'; result: JsonValue } | { status: 'defer'; reason: string }>;
  /** Existing authoritative delivery service; idempotent by call identity, never a direct run-status write. */
  complete(input: FastCanvasTaskInput, applied: JsonValue, call: FastCanvasTaskCall, signal: AbortSignal): Promise<void>;
  /** Existing receipts.submit with the original requestId; duplicate invocation must reuse the submission. */
  fallback(input: FastCanvasTaskInput, reason: string, signal: AbortSignal): Promise<void>;
}

/** Registry-installed task only; this module does not change admission or route live user requests. */
export function createFastCanvasTask(ports: FastCanvasTaskPorts) {
  return defineTask<FastCanvasTaskInput, Checkpoint, Result>({ name: 'aimo.canvas_fast', version: 1,
    initial: () => ({ phase: 'plan' }),
    phases: {
      async plan(task, runtime, context) {
        if (!await ports.active(task.input, runtime.signal)) throw new Error('canvas_fast_not_active');
        let captured = await runtime.memo<JsonValue>('captured-input', context) as FastCanvasTaskInput | undefined;
        if (!captured) {
          captured = ports.capture ? await ports.capture(task.input, runtime.signal) : task.input;
          if (!captured) return runtime.commit(() => ({ status: 'running', checkpoint: { phase: 'fallback', reason: 'canvas_area_unavailable' } }), context);
          captured = await runtime.memo('captured-input', JSON.parse(JSON.stringify(captured)) as JsonValue, context) as unknown as FastCanvasTaskInput;
        }
        let answer = await runtime.memo<Answer>('provider-answer', context);
        if (!answer) {
          try { answer = await ports.plan(captured, runtime.signal, { taskId: String(runtime.taskId), callId: `canvas-fast:${runtime.taskId}:model` }); }
          catch (error) {
            if (runtime.signal.aborted) throw error;
            return runtime.commit(() => ({ status: 'running', checkpoint: { phase: 'fallback', captured, reason: 'model_failed' } }), context);
          }
          // Model requests interrupted before this commit may retry; canvas mutations occur only after it.
          answer = await runtime.memo('provider-answer', answer, context);
        }
        await ports.record?.(captured, answer, { taskId: String(runtime.taskId), callId: `canvas-fast:${runtime.taskId}:model` }, runtime.signal);
        const plan = parseFastCanvasPlan(answer.text, captured.input);
        await runtime.commit(() => ({ status: 'running', checkpoint: plan.status === 'planned' ? { phase: 'apply', captured, plan } : { phase: 'fallback', captured, reason: plan.reason } }), context);
      },
      async apply(task, runtime, context) {
        const input = task.state.checkpoint.captured ?? task.input;
        if (!await ports.active(input, runtime.signal)) throw new Error('canvas_fast_not_active');
        const plan = task.state.checkpoint.plan;
        if (plan?.status !== 'planned') throw new Error('canvas_fast_plan_missing');
        const applied = await ports.apply(input, plan, { taskId: String(runtime.taskId), callId: `canvas-fast:${runtime.taskId}:apply` }, runtime.signal);
        await runtime.commit(() => ({ status: 'running', checkpoint: applied.status === 'applied' ? { phase: 'complete', captured: input, applied: applied.result } : { phase: 'fallback', captured: input, reason: applied.reason } }), context);
      },
      async complete(task, runtime, context) {
        const input = task.state.checkpoint.captured ?? task.input;
        if (!await ports.active(input, runtime.signal)) throw new Error('canvas_fast_not_active');
        const applied = task.state.checkpoint.applied;
        if (applied === undefined) throw new Error('canvas_fast_result_missing');
        await ports.complete(input, applied, { taskId: String(runtime.taskId), callId: `canvas-fast:${runtime.taskId}:complete`, commit: (work, commitContext) => runtime.commit(async tx => { await work(tx); return undefined; }, commitContext ?? context) }, runtime.signal);
        const answer = await runtime.memo<Answer>('provider-answer', context);
        await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: { route: 'canvas', applied, ...(answer ? { model: answer.model, usage: answer.usage } : {}) } } }), context);
      },
      async fallback(task, runtime, context) {
        const input = task.state.checkpoint.captured ?? task.input;
        if (!await ports.active(input, runtime.signal)) throw new Error('canvas_fast_not_active');
        const reason = task.state.checkpoint.reason ?? 'uncertain';
        if (input.canvasOnly) {
          const answer = await runtime.memo<Answer>('provider-answer', context);
          return runtime.commit(() => ({ status: 'terminal', outcome: { status: 'failed', error: { message: `canvas_arrangement_needs_clarification:${reason}` },
            result: { route: 'canvas', reason, ...(answer ? { model: answer.model, usage: answer.usage } : {}) } } }), context);
        }
        await ports.fallback(input, reason, runtime.signal);
        const answer = await runtime.memo<Answer>('provider-answer', context);
        await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'completed', result: { route: 'ordinary', reason, ...(answer ? { model: answer.model, usage: answer.usage } : {}) } } }), context);
      },
    },
    async abort(_task, runtime, context) {
      await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted', reason: 'canvas_fast_cancelled' } }), context);
    },
  });
}

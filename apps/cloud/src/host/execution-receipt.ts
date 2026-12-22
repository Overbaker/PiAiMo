// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { artifactReadPath, type ArtifactRef, type ExecutionReceipt } from '@aimo/host-api';
import type { ExecutionResult } from '@aimo/contracts';
import { receiptGenerations } from './receipt-generations.js';
import { executionResolved, executionUnresolved, UNRESOLVED_EXECUTION_GUIDANCE } from './execution-resolution.js';

export const NOT_DISPATCHED_GUIDANCE = 'This execution was refused before it reached the document, so nothing changed. Rediscover the target if its observation is stale and retry it once; no user confirmation is needed.';

export function executionReceipt(
  executionId: string, incarnation: string, result: ExecutionResult,
  metadata?: Pick<ExecutionReceipt, 'generation' | 'createdTargets'>,
  artifactName?: (ref: ArtifactRef) => string | undefined,
  options: { deadlineUtc?: string; now?: number } = {},
): ExecutionReceipt | undefined {
  const settled = executionResolved(result.snapshot);
  if (!settled && !executionUnresolved(result.snapshot, options.deadlineUtc, options.now)) return undefined;
  const outcome = !settled || result.snapshot.outcome === 'input_required' ? 'unknown' : result.snapshot.outcome;
  // A settled failure keeps its cause, so the agent can tell a refusal before dispatch from a failure in the document.
  const error = settled && outcome === 'failed' ? result.snapshot.error : undefined;
  const details = (error?.details ?? {}) as { stage?: unknown; cause?: unknown; dispatched?: unknown };
  const failure = error ? { error: { code: error.code, category: error.category, message: error.message, retryPolicy: error.retryPolicy,
    ...(details.stage !== undefined || details.cause !== undefined || details.dispatched !== undefined ? { details: { stage: details.stage, cause: details.cause, dispatched: details.dispatched } } : {}) },
    ...(details.dispatched === false ? { guidance: NOT_DISPATCHED_GUIDANCE } : {}) } : {};
  return {
    receiptId: `receipt:${executionId}:${result.snapshot.revision}`,
    outcome,
    artifacts: result.snapshot.artifactRefs.map(ref => ({ ...ref, readPath: artifactReadPath(ref, artifactName?.(ref)) })),
    report: { ...(result.report ?? {}), ...failure, ...(!settled ? { unresolved: true,
      guidance: UNRESOLVED_EXECUTION_GUIDANCE, ...(result.snapshot.error ? { error: result.snapshot.error } : {}),
      ...(!settled && options.deadlineUtc ? { deadlineUtc: options.deadlineUtc } : {}) } : {}) },
    ...receiptGenerations(result, incarnation, metadata),
  };
}

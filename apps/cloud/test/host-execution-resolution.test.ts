// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { executionResolved, executionUnresolved } from '../src/host/execution-resolution.js';
import type { ExecutionSnapshot } from '@aimo/contracts';
import { executionReceipt } from '../src/host/execution-receipt.js';
import { withResolutionGuidance } from '../src/host/execution-resolution.js';

const snapshot: ExecutionSnapshot = {
  executionId: 'execution', revision: 0, dispatchState: 'dispatch_intent', outcome: 'unknown', cancelState: 'none',
  resultCompleteness: 'pending', artifactRefs: [], targetObservation: { state: 'unknown', observedAt: null },
};

test('unknown pending work is unresolved only with failure evidence or an elapsed deadline', () => {
  assert.equal(executionUnresolved(snapshot, new Date(1001).toISOString(), 1000), false);
  assert.equal(executionUnresolved(snapshot, new Date(1000).toISOString(), 1000), true);
  for (const error of [
    { code: 'execution_unresolved', category: 'execution' as const },
    { code: 'device_disconnected', category: 'transport' as const },
  ]) assert.equal(executionUnresolved({ ...snapshot, error: { ...error, message: 'Unknown effect', traceId: 'trace', retryPolicy: 'reconcile_first' } }), true);
  assert.equal(executionUnresolved({ ...snapshot, error: { code: 'busy', category: 'busy', message: 'Busy', traceId: 'trace', retryPolicy: 'never' } }), false);
  assert.equal(executionUnresolved({ ...snapshot, dispatchState: 'terminal', outcome: 'succeeded' }, new Date(0).toISOString()), false);
  assert.equal(executionResolved({ ...snapshot, dispatchState: 'terminal' }), true);
});

test('unknown settled receipts keep immutable settlement content; wait and reconcile can add recovery guidance', () => {
  const report = { summary: 'Unknown host effect' };
  const receipt = executionReceipt('execution', 'incarnation', {
    snapshot: { ...snapshot, dispatchState: 'terminal' }, report, sourceEvidence: 'router_query',
  } as never, undefined, undefined, { deadlineUtc: new Date(0).toISOString() })!;
  assert.deepEqual(receipt.report, report);
  const visible = withResolutionGuidance(receipt);
  assert.equal(visible.report.unresolved, true);
  assert.match(String(visible.report.guidance), /Reconcile.*once.*read-only.*report.*person/);
  assert.deepEqual(receipt.report, report);
});

test('a settled failure keeps its cause, and a refusal before dispatch says a retry is safe', () => {
  const error = { code: 'target_not_observed', category: 'capability' as const, message: 'The frozen target is not available in current discovery.', traceId: 'trace', retryPolicy: 'reconcile_first' as const,
    details: { stage: 'target_validation', dispatched: false } };
  const failed = (details: Record<string, unknown>) => executionReceipt('execution', 'incarnation', {
    snapshot: { ...snapshot, dispatchState: 'terminal', outcome: 'failed', resultCompleteness: 'complete', error: { ...error, details } }, report: null, sourceEvidence: 'router_response',
  } as never)!;
  const refused = failed(error.details);
  assert.equal(refused.outcome, 'failed');
  assert.equal((refused.report.error as { code: string }).code, 'target_not_observed');
  assert.match(String(refused.report.guidance), /refused before it reached the document.*retry it once.*no user confirmation/);
  const dispatched = failed({ stage: 'execution', dispatched: true });
  assert.equal((dispatched.report.error as { code: string }).code, 'target_not_observed');
  assert.equal(dispatched.report.guidance, undefined);
  const succeeded = executionReceipt('execution', 'incarnation', { snapshot: { ...snapshot, dispatchState: 'terminal', outcome: 'succeeded', resultCompleteness: 'complete' }, report: null } as never)!;
  assert.deepEqual(succeeded.report, {});
});

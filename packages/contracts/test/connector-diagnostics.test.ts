// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { assertContract, assertResponse } from '../src/index.js';
import type { ApiError, ExecutionResult } from '../src/index.js';

const executionId = '8c8d19f0-0000-4000-8000-000000000001';
const traceId = '3f7a2c10-0000-4000-8000-000000000002';
/** What a connector released before the diagnostic fields emitted. */
const legacyError: ApiError = {
  code: 'connector_failure', category: 'execution', retryPolicy: 'reconcile_first', traceId,
  message: 'Connector could not complete this request; inspect its local diagnostic record.',
  details: { executionId, sourceLayer: 'connector' },
};
const diagnosedError: ApiError = {
  ...legacyError,
  details: { ...legacyError.details, stage: 'input_download', cause: 'network', dispatched: false, summary: 'stage=input_download; cause=network; chain=TypeError > Error(ENOTFOUND)' },
};
const notDispatched = (error: ApiError): ExecutionResult => ({
  snapshot: {
    executionId, routerRunId: '5d1e9a20-0000-4000-8000-000000000003', revision: 2, dispatchState: 'terminal', cancelState: 'none', outcome: 'failed',
    resultCompleteness: 'complete', targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [], error,
  },
  report: null, sourceEvidence: 'not_dispatched',
});

test('connector errors without diagnostic fields still validate for producers and consumers', () => {
  assert.equal(assertContract('ApiError', legacyError), legacyError);
  assert.equal(assertResponse('ApiError', legacyError), legacyError);
  const result = notDispatched(legacyError);
  assert.equal(assertContract('ExecutionResult', result), result);
  assert.equal(assertResponse('ExecutionResult', result), result);
  const { details: _details, ...withoutDetails } = legacyError;
  assert.equal(assertContract<ApiError>('ApiError', withoutDetails).traceId, traceId);
});

test('connector errors carrying stage, cause, dispatched and summary validate for producers and consumers', () => {
  assert.equal(assertContract('ApiError', diagnosedError), diagnosedError);
  const result = notDispatched(diagnosedError);
  assert.equal(assertContract('ExecutionResult', result), result);
  assert.equal(assertResponse('ExecutionResult', result), result);
  assert.equal(assertContract('ExecutionSnapshot', result.snapshot), result.snapshot);
});

test('diagnostic fields are bounded and enumerated', () => {
  const withDetails = (details: Record<string, unknown>) => ({ ...diagnosedError, details: { ...diagnosedError.details, ...details } });
  assert.throws(() => assertContract('ApiError', withDetails({ summary: 'x'.repeat(513) })));
  assert.equal(assertContract<ApiError>('ApiError', withDetails({ summary: 'x'.repeat(512) })).details!.summary!.length, 512);
  assert.throws(() => assertContract('ApiError', withDetails({ summary: '' })));
  assert.throws(() => assertContract('ApiError', withDetails({ stage: 'somewhere' })));
  assert.throws(() => assertContract('ApiError', withDetails({ cause: 'ENOTFOUND' })));
  assert.throws(() => assertContract('ApiError', withDetails({ dispatched: 'no' })));
  // A consumer never weakens enumerations it knows: an unknown stage is rejected there too.
  assert.throws(() => assertResponse('ApiError', withDetails({ stage: 'somewhere' })));
});

test('an older consumer that does not know the fields tolerates them as optional extensions', () => {
  // Old consumers see the new names exactly as they see any unknown optional detail field.
  const { stage, cause, dispatched, summary, ...known } = diagnosedError.details!;
  const asSeenByOldConsumer = { ...diagnosedError, details: { ...known, futureStage: stage, futureCause: cause, futureDispatched: dispatched, futureSummary: summary } };
  assert.equal(assertResponse('ApiError', asSeenByOldConsumer), asSeenByOldConsumer);
  assert.throws(() => assertContract('ApiError', asSeenByOldConsumer), 'strict producers still refuse undeclared fields');
});

test('the Cloud welcome may advertise the connector diagnostics version; older welcomes omit it', () => {
  const welcome = { schemaVersion: 'aimo/handshake/v1', kind: 'welcome', deviceId: 'device-one', protocolVersion: 'aimo/v1', connectionEpoch: 'epoch-one', heartbeatIntervalMs: 15000, maxMessageBytes: 4194304, serverTime: '2026-09-25T00:00:00.000Z' };
  assertContract('ConnectorWelcome', welcome);
  assertContract('ConnectorWelcome', { ...welcome, connectorDiagnostics: 1 });
  assert.throws(() => assertContract('ConnectorWelcome', { ...welcome, connectorDiagnostics: 0 }));
  assert.throws(() => assertContract('ConnectorWelcome', { ...welcome, connectorDiagnostics: 'yes' }));
});

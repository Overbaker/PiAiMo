// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AiMoSessionService } from '../src/sessions.js';
import { credentialHash } from '../src/auth.js';
import type { RunRecord } from '../src/records.js';
import type { PiDiagnostic } from '../src/workflow-metrics.js';
import { traceToolCallId, summarizeTaskTrace } from '../src/task-trace.js';
const accounts = [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', credentialHash: credentialHash('test-only-password') }];

test('session collector binds delayed nested spans to the owning call and persists code evidence', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-task-trace-wiring-'));
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://localhost', accounts });
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const store = service.store;
  store.put('run', 'run', { projectId: 'project', run: { runId: 'run' }, metrics: { modelTurns: 0, invalidToolCalls: 0 } });
  store.put('task_association', 'run:tool:slow', { stepId: 'survey' });
  store.put('task_association', 'run:tool:fast', { stepId: 'review' });
  store.put('tool_call', 'run:slow', 'execution');
  store.put('execution', 'execution', { submit: { runId: 'run', projectId: 'project', executionId: 'execution' }, snapshot: { artifactRefs: [{ artifactId: 'evidence', version: 1 }] } });
  const emit = (event: PiDiagnostic) => (service as unknown as { recordDiagnostic(runId: string, event: PiDiagnostic): void }).recordDiagnostic('run', event);
  emit({ kind: 'route', id: 'surface', parentId: 'slow', phase: 'surface', trigger: 'test', startedAt: new Date().toISOString(), durationMs: 1 });
  emit({ kind: 'tool', toolCallId: 'fast', name: 'aimo_read_artifact', source: 'cloud', durationMs: 2, isError: false });
  emit({ kind: 'route', id: 'discover', parentId: 'surface', phase: 'discovery', trigger: 'test', startedAt: new Date().toISOString(), durationMs: 3, reason: 'epoch-changed' });
  emit({ kind: 'task_stage', id: 'prepared', parentId: 'fast', toolCallId: 'fast', stage: 'prepare', startedAt: new Date().toISOString(), durationMs: 1, status: 'succeeded', task: { evidenceRefs: [{ artifactId: 'candidate', version: 1 }] } });
  const metrics = store.require<RunRecord>('run', 'run').metrics;
  assert.equal(metrics.trace!.events[1]!.task!.stepId, 'review');
  assert.deepEqual(metrics.trace!.events[2]!.task, { stepId: 'survey', executionId: 'execution', evidenceRefs: [{ artifactId: 'evidence', version: 1 }] });
  assert.deepEqual(metrics.trace!.events[3]!.task, { stepId: 'review', evidenceRefs: [{ artifactId: 'candidate', version: 1 }] });
  assert.equal(metrics.tools!.aimo_read_artifact!.calls, 1, 'nested spans do not inflate outer tool metrics');
  assert.deepEqual(summarizeTaskTrace(metrics).links.artifactKeys.sort(), ['candidate:1', 'evidence:1']);
});

test('collector does not borrow a foreign execution or admit unbounded task metadata', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-task-trace-scope-'));
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://localhost', accounts });
  t.after(async () => { await service.close(); rmSync(directory, { recursive: true, force: true }); });
  service.store.put('run', 'run', { projectId: 'project', run: { runId: 'run' }, metrics: { modelTurns: 0, invalidToolCalls: 0 } });
  service.store.put('tool_call', 'run:call', 'foreign');
  service.store.put('execution', 'foreign', { submit: { runId: 'other', projectId: 'other', executionId: 'foreign' }, snapshot: { artifactRefs: [{ artifactId: 'secret', version: 1 }] } });
  const event: PiDiagnostic = { kind: 'tool', toolCallId: 'call', name: 'aimo_create_code', source: 'cloud', durationMs: 1, isError: false, task: { stepId: 'x'.repeat(10000) } };
  (service as unknown as { recordDiagnostic(runId: string, event: PiDiagnostic): void }).recordDiagnostic('run', event);
  const record = service.store.require<RunRecord>('run', 'run');
  assert.equal(record.metrics.trace!.events[0]!.task, undefined);
  assert.equal(JSON.stringify(record.metrics).includes('secret'), false);
  assert.equal(record.metrics.tools!.aimo_create_code!.calls, 1);
});

test('trace parent walk is bounded on cycles and does not assign model requests to an active tool', () => {
  const a: PiDiagnostic = { kind: 'route', id: 'a', parentId: 'b', phase: 'surface', trigger: 'test', startedAt: new Date().toISOString(), durationMs: 0 };
  const b: PiDiagnostic = { ...a, id: 'b', parentId: 'a' };
  assert.equal(traceToolCallId(a, [a, b]), undefined);
  assert.equal(traceToolCallId({ kind: 'request_start', requestId: 'request', startedAt: new Date().toISOString() }, [a, b]), undefined);
});

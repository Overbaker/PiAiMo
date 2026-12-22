// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { assertContract, assertResponse, routeRegistry } from '../src/index.js';
import type { CompletionRequest, CompletionReport, ProjectSettingsUpdate } from '../src/index.js';

const fixtures = JSON.parse(readFileSync(new URL('../protocol/fixtures.json', import.meta.url), 'utf8')) as { valid: Array<{ schema: string; value: Record<string, unknown> }> };
const fixture = (schema: string) => structuredClone(fixtures.valid.find(value => value.schema === schema)!.value);
const historicalRun = () => fixture('Conversation').currentRun as Record<string, unknown>;
const blocker = { blockedBy: 'host', code: 'host_not_ready', message: 'Open a Rhino document.', next: { hint: 'Open Rhino and continue.' } };
const blockedRun = () => ({ ...historicalRun(), phase: 'terminal', outcome: 'blocked', blockers: [blocker] });

test('historical Run without blockers or approvalResolution remains valid', () => {
  const run = historicalRun();
  delete run.blockers;
  delete run.approvalResolution;
  assertContract('Run', run);
  assertResponse('Run', run);
  for (const outcome of ['succeeded', 'failed', 'cancelled', 'abandoned']) assertContract('Run', { ...run, phase: 'terminal', outcome, executionSummaries: [], cancelSummary: { requested: outcome === 'cancelled', modelStopped: true, executions: [] } });
});

test('historical Project without settings remains valid', () => {
  const project = fixture('Project');
  delete project.settings;
  assertContract('Project', project);
  assertResponse('Project', project);
});

test('blocked runs require one to eight blockers', () => {
  assertContract('Run', blockedRun());
  assertResponse('Run', blockedRun());
  assertContract('Run', { ...blockedRun(), blockers: Array(8).fill(blocker) });
  for (const blockers of [[], Array(9).fill(blocker)]) assert.throws(() => assertContract('Run', { ...blockedRun(), blockers }));
  const { blockers: _, ...missing } = blockedRun();
  assert.throws(() => assertContract('Run', missing));
  assert.throws(() => assertResponse('Run', { ...blockedRun(), blockers: [] }));
  assertContract('Run', { ...historicalRun(), phase: 'recovery_required', blockers: [blocker] });
});

test('blockers enforce category, action, text bounds and retry timestamp', () => {
  for (const blockedBy of ['host', 'capability', 'quota', 'auth']) assertContract('RunBlocker', { ...blocker, blockedBy, retryAt: '2026-10-04T10:00:00Z' });
  assertContract('RunBlocker', { ...blocker, message: 'm'.repeat(1024), next: { tool: 'aimo_discover', hint: 'h'.repeat(512) } });
  for (const patch of [{ blockedBy: 'internal' }, { message: 'm'.repeat(1025) }, { next: { hint: 'h'.repeat(513) } }, { next: {} }, { retryAt: 'tomorrow' }]) assert.throws(() => assertContract('RunBlocker', { ...blocker, ...patch }));
});

test('approval resolution supports all sources with optional nonnegative revisions', () => {
  for (const source of ['intent', 'project', 'default']) {
    assertContract('Run', { ...historicalRun(), approvalResolution: { source } });
    assertContract('Run', { ...historicalRun(), approvalResolution: { source, projectSettingsRevision: 0 } });
  }
  for (const value of [{ source: 'draft' }, { source: 'project', projectSettingsRevision: -1 }, { source: 'project', projectSettingsRevision: 0.5 }]) assert.throws(() => assertContract('ApprovalResolution', value));
});

test('project settings and update enforce approval mode and revision', () => {
  for (const approvalMode of ['ask', 'yolo'] as const) {
    const update: ProjectSettingsUpdate = { approvalMode, expectedRevision: 0 };
    assertContract('ProjectSettingsUpdate', update);
    assertContract('Project', { ...fixture('Project'), settings: { approvalMode, revision: 0 } });
  }
  for (const patch of [{ approvalMode: 'auto' }, { expectedRevision: -1 }, { expectedRevision: 0.5 }]) assert.throws(() => assertContract('ProjectSettingsUpdate', { approvalMode: 'ask', expectedRevision: 0, ...patch }));
  assert.throws(() => assertContract('ProjectSettingsUpdate', { approvalMode: 'ask' }));
  assert.throws(() => assertContract('ProjectSettings', { approvalMode: 'ask', revision: -1 }));
});

test('project settings PATCH is available through the generated API registry', () => {
  assert.deepEqual(routeRegistry.find(route => route.operationId === 'updateProjectSettings'), {
    operationId: 'updateProjectSettings', method: 'PATCH', path: '/api/v1/projects/{id}/settings',
    requestSchema: 'ProjectSettingsUpdate', responseSchema: 'Project', successStatus: 200, auth: 'session',
  });
  const openapi = JSON.parse(readFileSync(new URL('../protocol/openapi.json', import.meta.url), 'utf8'));
  const patch = openapi.paths['/api/v1/projects/{id}/settings'].patch;
  assert.equal(patch.responses['409'].content['application/json'].schema.$ref, './schema.json#/$defs/ApiError');
  assert.equal(patch.requestBody.content['application/json'].schema.$ref, './schema.json#/$defs/ProjectSettingsUpdate');
});

test('completion reports accept every status and collector kind with bounded pagination', () => {
  const report: CompletionReport = { status: 'verified', checkedRevision: 0, unmet: [] };
  for (const status of ['verified', 'blocked', 'unmet']) assertContract('CompletionReport', { ...report, status });
  const unmet = ['plan', 'visual', 'delivery', 'quality', 'worker', 'execution'].map(kind => ({ id: kind, kind, code: 'evidence_missing', message: 'Check evidence.', next: { hint: 'Continue checking.' }, stepId: 'step.one', executionId: 'execution.one', obligationId: 'obligation.one' }));
  assertContract('CompletionReport', { ...report, status: 'unmet', unmet, nextCursor: 'page.two' });
  assertContract('CompletionReport', { ...report, unmet: Array(64).fill(unmet[0]) });
  assert.throws(() => assertContract('CompletionReport', { ...report, unmet: Array(65).fill(unmet[0]) }));
  assert.throws(() => assertContract('CompletionReport', { ...report, checkedRevision: 0.5 }));
  assert.throws(() => assertContract('CompletionReport', { ...report, unmet: [{ ...unmet[0], kind: 'other' }] }));
});

test('completion model input retains historical shape and excludes server retryAt', () => {
  const request: CompletionRequest = { summary: 'Completed.', artifactRefs: [] };
  assertContract('CompletionRequest', request);
  assertContract('CompletionRequest', { ...request, disposition: 'complete' });
  assertContract('CompletionRequest', { ...request, disposition: 'blocked', blockers: [blocker] });
  assert.throws(() => assertContract('CompletionRequest', { ...request, disposition: 'failed' }));
  for (const blockers of [[], Array(9).fill(blocker), [{ ...blocker, retryAt: '2026-10-04T10:00:00Z' }]]) assert.throws(() => assertContract('CompletionRequest', { ...request, blockers }));
});

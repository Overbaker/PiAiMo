// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { credentialHash } from '../src/auth.js';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';
import { id } from '../src/store.js';
import { recordOrchestrationDecision, recordWorkerPolicySnapshot } from '../src/subagents/policy-projection.js';
import type { RunMetrics } from '../src/workflow-metrics.js';

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-run-diagnostics-'));
  const accounts = ['owner', 'outsider'].map(name => ({ principalId: name, accountName: name, displayName: name, credentialHash: credentialHash('test-only') }));
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts, piFactory: { history: () => [], open: async () => { throw new Error('Diagnostics must not prompt a model.'); } } });
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' });
  t.after(async () => { await http.close(); rmSync(directory, { recursive: true, force: true }); });
  const ownerCookie = 'aimo_session=' + service.auth.login('owner', 'test-only').sessionId;
  const outsiderCookie = 'aimo_session=' + service.auth.login('outsider', 'test-only').sessionId;
  const actor = service.auth.authenticate(ownerCookie, undefined);
  const project = service.createProject(actor, 'Private diagnostic fixture');
  const runId = id();
  const metrics: RunMetrics = { modelTurns: 63, invalidToolCalls: 0, requests: [{ kind: 'request', headerChanged: false } as NonNullable<RunMetrics['requests']>[number]], tokens: { input: 100, cacheRead: 900, output: 10, reasoning: 0 } };
  service.store.put('run', runId, { projectId: project.projectId, principalId: 'owner', run: { runId, phase: 'terminal', outcome: 'succeeded' }, metrics });
  await http.listen(0);
  const address = http.server.address(); assert.ok(address && typeof address !== 'string');
  return { service, runId, ownerCookie, outsiderCookie, url: `http://127.0.0.1:${address.port}/api/v1/runs/${runId}/diagnostics` };
}

test('run diagnostic export preserves historical unknown and partial coverage without modifying Run', async t => {
  const { service, runId, ownerCookie, url } = await fixture(t);
  const before = service.store.require('run', runId);
  const response = await fetch(url, { headers: { Cookie: ownerCookie } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.json() as any;
  assert.equal(body.runId, runId);
  assert.equal(body.metrics.tokens.cacheRead, 900);
  assert.deepEqual(body.workers.policy, { state: 'unknown', reason: 'historical_snapshot_missing' });
  assert.equal(body.requestCoverage.expected, 63);
  assert.equal(body.requestCoverage.observed, 1);
  assert.equal(body.requestCoverage.headerStability, 'unknown');
  assert.equal(body.requestCoverage.status, 'partial');
  assert.equal(body.metrics.taskTrace.coverage.sampling, 'unavailable');
  assert.equal(body.metrics.taskTrace.coverage.expectedModelTurns, 63);
  assert.equal(body.metrics.taskTrace.timing.endToEndMs, null);
  assert.deepEqual(service.store.require('run', runId), before);
  assert.equal(service.store.all('worker_policy_snapshot').length, 0, 'export does not backfill historical policy from current configuration');
});

test('run diagnostic export requires a session and project authority', async t => {
  const { outsiderCookie, url } = await fixture(t);
  const anonymous = await fetch(url); assert.equal(anonymous.status, 401);
  const denied = await fetch(url, { headers: { Cookie: outsiderCookie } }); assert.equal(denied.status, 403);
  assert.equal((await denied.text()).includes('historical_snapshot_missing'), false);
});

test('run diagnostic export includes scoped worker facts and bounded decisions', async t => {
  const { service, runId, ownerCookie, url } = await fixture(t);
  recordWorkerPolicySnapshot(service.store, runId, { revision: 'configured', allowed: [{ provider: 'fixture', id: 'fast' }], serviceFastModel: { provider: 'fixture', id: 'fast' } }, { toolNames: ['aimo_delegate'], exposureScope: 'pi_registered' });
  for (let index = 0; index < 260; index++) recordOrchestrationDecision(service.store, runId, 'code-' + index, 'aimo_create_code', { mode: 'direct', reason: 'Small self-contained diagnostic.' });
  recordOrchestrationDecision(service.store, 'another-run', 'foreign-call', 'aimo_create_code', { mode: 'direct', reason: 'Private foreign reason.' });
  const response = await fetch(url, { headers: { Cookie: ownerCookie } }); assert.equal(response.status, 200);
  const body = await response.json() as any;
  assert.equal(body.workers.policy.snapshots[0].toolExposure.scope, 'pi_registered');
  assert.equal(body.workers.policy.snapshots[0].availability.network, 'unknown');
  assert.equal(body.workers.decisions.length, 256);
  assert.equal(body.workers.decisionsDropped, 4);
  assert.equal(JSON.stringify(body).includes('Private foreign reason.'), false);
});

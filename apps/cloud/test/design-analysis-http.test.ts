// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertContract } from '@aimo/contracts';
import type { DesignAnalysisDatasetCreate, DesignAnalysisDatasetView, DesignAnalysisMetricView, DesignAnalysisRenderView, SchemaName } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';
import { credentialHash } from '../src/auth.js';
import { bytesHash } from '../src/store.js';
async function setup(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-analysis-http-'));
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts: ['owner', 'outsider'].map(name => ({ principalId: name, accountName: name, displayName: name, credentialHash: credentialHash('test-only') })), piFactory: { history: () => [], open: async () => { throw Error('Analysis editing must not dispatch'); } } });
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000', designWorkflows: true });
  t.after(async () => { await http.close(); rmSync(directory, { recursive: true, force: true }); });
  const login = service.auth.login('owner', 'test-only'), outsider = service.auth.login('outsider', 'test-only');
  const project = service.createProject(service.auth.authenticate('aimo_session=' + login.sessionId, undefined), 'Analysis');
  await http.listen(0); const address = http.server.address(); assert.ok(address && typeof address !== 'string'); const base = `http://127.0.0.1:${address.port}`;
  const request = (path: string, method = 'GET', body?: unknown, extra: Record<string, string> = {}) => fetch(base + '/api/v1/' + path, { method, headers: { Cookie: 'aimo_session=' + login.sessionId, Origin: 'http://127.0.0.1:3000', 'X-CSRF-Token': login.session.csrfToken, 'Content-Type': 'application/json', ...extra }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const bytes = Buffer.from('immutable model fixture');
  const ticket = await (await request(`projects/${project.projectId}/uploads`, 'POST', { name: 'Scheme.3dm', kind: 'model', mediaType: 'application/octet-stream', purpose: 'reference', size: bytes.length, parentRefs: [] })).json() as any;
  assert.equal((await fetch(base + new URL(ticket.uploadUrl, base).pathname, { method: 'PUT', headers: { Authorization: 'Bearer ' + ticket.uploadToken, 'Content-Type': 'application/octet-stream' }, body: bytes })).status, 200);
  const completed = await (await request(`uploads/${ticket.uploadId}/complete`, 'POST', { size: bytes.length, contentHash: bytesHash(bytes) })).json() as any;
  const input: DesignAnalysisDatasetCreate = { clientRequestId: 'dataset', title: 'Private analysis', evidenceKind: 'calculated', sourceRefs: [{ sourceModelRef: completed.artifactRef }], producer: { name: 'solver', version: '1', method: 'area', methodVersion: '1' }, conditions: { scenario: 'baseline', inclusionRules: 'gross', parameters: {} }, fields: [{ fieldId: 'area', quantity: 'area', unit: 'm2', values: [10, 20], quality: ['valid', 'valid'] }], spatialMapping: { kind: 'none', ids: [] }, coordinateFrame: { system: 'model_3d', unit: 'm', dimension: 3 } };
  return { service, request, input, base, root: `projects/${project.projectId}/analysis`, outsider: { Cookie: 'aimo_session=' + outsider.sessionId, 'X-CSRF-Token': outsider.session.csrfToken } };
}
async function success<T>(response: Response, schema: SchemaName): Promise<T> { assert.equal(response.status, 200, await response.clone().text()); return assertContract<T>(schema, await response.json()); }

test('all nine analysis HTTP operations preserve strict DTOs and separate rendering from calculation', async t => {
  const s = await setup(t), ds = await success<DesignAnalysisDatasetView>(await s.request(s.root + '/datasets', 'POST', s.input), 'DesignAnalysisDatasetView');
  assert.deepEqual(await success(await s.request(s.root + '/datasets/' + ds.dataset.datasetId), 'DesignAnalysisDatasetView'), ds);
  const m = await success<DesignAnalysisMetricView>(await s.request(s.root + '/metrics', 'POST', { clientRequestId: 'metric', datasetId: ds.dataset.datasetId, fieldId: 'area', statistic: 'sum', inclusionRules: 'gross' }), 'DesignAnalysisMetricView');
  assert.deepEqual(await success(await s.request(s.root + '/metrics/' + m.metric.metricId), 'DesignAnalysisMetricView'), m);
  const compared = await success<any>(await s.request(s.root + '/metrics/compare', 'POST', { leftMetricId: m.metric.metricId, rightMetricId: m.metric.metricId }), 'DesignAnalysisComparison'); assert.equal(compared.comparable, true); assert.equal(compared.verified, false);
  const r = await success<DesignAnalysisRenderView>(await s.request(s.root + '/renders', 'POST', { clientRequestId: 'render', datasetId: ds.dataset.datasetId, fieldId: 'area', style: { legend: { palette: 'red', min: 0, max: 30 } } }), 'DesignAnalysisRenderView');
  assert.deepEqual(await success(await s.request(s.root + '/renders/' + r.render.renderId), 'DesignAnalysisRenderView'), r);
  const colored = await success<DesignAnalysisRenderView>(await s.request(s.root + '/renders/' + r.render.renderId, 'PATCH', { expectedRevision: 0, style: { legend: { palette: 'blue', min: 0, max: 30 } } }), 'DesignAnalysisRenderView'); assert.equal(colored.requiresCalculation, false);
  const stale = await success<DesignAnalysisDatasetView>(await s.request(s.root + '/datasets/' + ds.dataset.datasetId + '/conditions', 'PATCH', { expectedRevision: 0, conditions: { ...s.input.conditions, scenario: 'summer' } }), 'DesignAnalysisDatasetView'); assert.equal(stale.stale, true);
  assert.equal((await success<DesignAnalysisRenderView>(await s.request(s.root + '/renders/' + r.render.renderId), 'DesignAnalysisRenderView')).requiresCalculation, true);
  assert.equal(s.service.store.all('run').length, 0); assert.equal(s.service.store.all('execution').length, 0);
});

test('analysis HTTP uses real project authorization, CSRF and strict DTO validation', async t => {
  const s = await setup(t);
  assert.equal((await fetch(s.base + '/api/v1/' + s.root + '/datasets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(s.input) })).status, 401);
  assert.equal((await s.request(s.root + '/datasets', 'POST', s.input, { 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await s.request(s.root + '/datasets', 'POST', { ...s.input, verified: true })).status, 400);
  assert.equal((await s.request(s.root + '/datasets', 'POST', s.input, s.outsider)).status, 403);
  const ds = await success<DesignAnalysisDatasetView>(await s.request(s.root + '/datasets', 'POST', s.input), 'DesignAnalysisDatasetView');
  const denied = await s.request(s.root + '/datasets/' + ds.dataset.datasetId, 'GET', undefined, s.outsider); assert.equal(denied.status, 403); assert.ok(!(await denied.text()).includes('Private analysis'));
  assert.equal((await s.request(s.root + '/datasets/' + ds.dataset.datasetId + '/conditions', 'PATCH', { expectedRevision: 0, conditions: s.input.conditions }, s.outsider)).status, 403);
  assert.equal((await s.request(s.root + '/metrics', 'POST', { clientRequestId: 'metric', datasetId: ds.dataset.datasetId, fieldId: 'area', statistic: 'sum', inclusionRules: 'gross' }, s.outsider)).status, 403);
  assert.equal((await s.request(s.root + '/renders', 'POST', { clientRequestId: 'render', datasetId: ds.dataset.datasetId, fieldId: 'area', style: { legend: { palette: 'red', min: 0, max: 30 } } }, s.outsider)).status, 403);
});

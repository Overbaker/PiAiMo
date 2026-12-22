// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { RouterAdapter } from '../src/router.js';
import { AIMO_GH_COMPONENT_TYPE_ID } from '../src/gh-component-discovery.js';
import { reportSummary } from '../src/reports.js';
import { FakeArtifacts, submit } from './helpers.js';
import { GhInventoryRouter } from './support/gh-inventory.js';

const documentTarget = (router: GhInventoryRouter, documentId = router.documents[0]!) => ({ kind: 'host_selector' as const, deviceId: 'device-one', hostInstanceId: router.hostId, targetKind: 'Grasshopper' as const, scope: 'GhDocument' as const, documentId });

test('GH component discovery follows pages, pins the document and filters executable product types', async () => {
  assert.ok(readFileSync(new URL('../../../AiMo.Grasshopper/Component/AiMoComponent.cs', import.meta.url), 'utf8').includes(AIMO_GH_COMPONENT_TYPE_ID));
  const router = new GhInventoryRouter(); const document = documentTarget(router);
  const ordinary = Array.from({ length: 200 }, () => router.component('AiMoGH name is not type proof', randomUUID()));
  const actual = router.component('Real controller'); router.components.set(document.documentId, [...ordinary, actual]);
  const adapter = new RouterAdapter('device-one', router, new FakeArtifacts());
  const result = await adapter.discover({ includeTargets: true, includeCapabilities: true, target: document });
  const components = result.targets.targets.filter(entry => entry.target.kind === 'host_selector' && entry.target.scope === 'GhComponent');
  assert.equal(result.targets.completeness, 'complete'); assert.equal(components.length, 1);
  assert.equal(components[0]!.target.kind === 'host_selector' && components[0]!.target.scope === 'GhComponent' && components[0]!.target.componentId, actual.InstanceId);
  const calls = router.requests.filter(request => request.operationName === 'gh_list_components');
  assert.deepEqual(calls.map(request => request.parameters.Page.Offset), [0, 200]);
  assert.ok(calls.every(request => request.hostInstanceId === router.hostId && request.target.documentId === document.documentId));
  assert.ok(result.targets.targets.some(entry => entry.target.kind === 'host_selector' && entry.target.scope === 'GhDocument' && entry.target.documentId === router.documents[1]));
});

for (const fault of ['foreign-document', 'bad-id', 'duplicate', 'bad-count', 'bad-type', 'failed', 'throw', 'wrong-run'] as const) test('untrusted component inventory stays partial without selectable components: ' + fault, async () => {
  const router = new GhInventoryRouter(); router.fault = fault;
  const result = await new RouterAdapter('device-one', router, new FakeArtifacts()).discover({ includeTargets: true, includeCapabilities: true, target: documentTarget(router) });
  assert.equal(result.targets.completeness, 'partial');
  assert.equal(result.targets.targets.filter(entry => entry.target.kind === 'host_selector' && entry.target.scope === 'GhComponent').length, 0);
});

test('inventory request budget is bounded and missing inventory support is not a complete empty canvas', async () => {
  const router = new GhInventoryRouter(); router.components.set(router.documents[0]!, Array.from({ length: 1700 }, () => router.component('Controller')));
  const adapter = new RouterAdapter('device-one', router, new FakeArtifacts());
  const result = await adapter.discover({ includeTargets: true, includeCapabilities: true, target: documentTarget(router) });
  assert.equal(result.targets.completeness, 'partial'); assert.equal(router.requests.filter(value => value.operationName === 'gh_list_components').length, 8);
  router.exposeInventory = false;
  const unavailable = await adapter.discover({ includeTargets: true, includeCapabilities: true, target: documentTarget(router) });
  assert.equal(unavailable.targets.completeness, 'partial');
});

test('current component selector supports apply and deleted/foreign selectors are refused before dispatch', async () => {
  const router = new GhInventoryRouter(); const adapter = new RouterAdapter('device-one', router, new FakeArtifacts());
  const discovered = await adapter.discover({ includeTargets: true, includeCapabilities: true, target: documentTarget(router) });
  const target = discovered.targets.targets.find(entry => entry.target.kind === 'host_selector' && entry.target.scope === 'GhComponent')!.target;
  const input = await submit({ target, operationOrCode: { kind: 'compose', action: 'ComponentApply', spec: { displayLabel: 'Controller', summary: 'Fixture', body: ['Print("fixture");'] } } });
  const prepared = await adapter.prepare(input, randomUUID());
  assert.equal(prepared.verb, 'Compose'); assert.equal((prepared.request.target as any).instanceId, target.kind === 'host_selector' && target.scope === 'GhComponent' && target.componentId);
  router.components.set(router.documents[0]!, []);
  await assert.rejects(adapter.prepare(input, randomUUID()), /frozen target is not available/);
  assert.equal(router.requests.filter(request => request.action === 'ComponentApply').length, 0);
});

test('real-shaped Scaffold is code-only and creates no component target', async () => {
  const router = new GhInventoryRouter(); const target = documentTarget(router);
  const input = await submit({ target, operationOrCode: { kind: 'compose', action: 'ComponentScaffold', spec: { displayLabel: 'Controller', summary: 'Fixture', body: ['Print("fixture");'] } } });
  const adapter = new RouterAdapter('device-one', router, new FakeArtifacts()); const prepared = await adapter.prepare(input, randomUUID());
  const result = await adapter.dispatch(prepared);
  assert.equal(reportSummary(input, result.value, true).target, null);
  assert.equal(router.components.get(target.documentId)!.length, 2);
});

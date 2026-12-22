// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildModels, parseModelRoles, validateModels } from '../src/models.js';
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux';

test('canvas planner is optional and absent configuration does not change the parent', async () => {
  const faux = fauxProvider({ provider: 'canvas-role-test', models: [{ id: 'parent' }, { id: 'summary' }] });
  const models = buildModels({ providers: {}, models: { parent: { provider: faux.provider.id, id: 'parent' }, compaction: { provider: faux.provider.id, id: 'summary' } } }, { provider: faux.provider });
  await validateModels(models);
  assert.equal(models.parent.id, 'parent'); assert.equal(models.health.parent.available, true);
  assert.equal(models.roles.canvasPlanner, undefined); assert.equal(models.health.canvasPlanner.available, false);
});

test('canvas planner is an independent configured role and preserves model identity', async () => {
  const faux = fauxProvider({ provider: 'canvas-role-test', models: [{ id: 'parent' }, { id: 'summary' }, { id: 'canvas' }] });
  const roles = parseModelRoles({ parent: { provider: faux.provider.id, id: 'parent' }, compaction: { provider: faux.provider.id, id: 'summary' }, canvasPlanner: { provider: faux.provider.id, id: 'canvas' } });
  const models = buildModels({ providers: {}, models: roles }, { provider: faux.provider });
  await validateModels(models);
  assert.equal(models.resolve('canvasPlanner').id, 'canvas'); assert.equal(models.parent.id, 'parent');
  assert.equal(models.models.getModel(models.resolve('canvasPlanner').provider, models.resolve('canvasPlanner').model.modelId)?.id, 'canvas');
});


test('provider latency routing is explicit, validated, revisioned and isolated from shared model metadata', () => {
  const faux = fauxProvider({ provider: 'openrouter', models: [{ id: 'shared' }] });
  const base = { parent: { provider: 'openrouter', id: 'shared' }, compaction: { provider: 'openrouter', id: 'shared' }, canvasPlanner: { provider: 'openrouter', id: 'shared' } };
  const plain = buildModels({ providers: {}, models: base }, { provider: faux.provider });
  const routed = buildModels({ providers: {}, models: { ...base, canvasPlanner: { ...base.canvasPlanner, providerRouting: { sort: 'latency' } } } }, { provider: faux.provider });
  assert.equal(plain.roles.canvasPlanner?.providerRouting, undefined);
  assert.deepEqual(routed.roles.canvasPlanner?.providerRouting, { sort: 'latency' });
  assert.equal(routed.parent.providerRouting, undefined);
  assert.notEqual(plain.configRevision, routed.configRevision);
  assert.deepEqual(plain.models.getModel('openrouter', 'shared'), routed.models.getModel('openrouter', 'shared'));
  for (const providerRouting of [null, [], {}, { sort: 'price' }, { sort: 'latency', only: ['provider'] }]) {
    assert.throws(() => parseModelRoles({ canvasPlanner: { ...base.canvasPlanner, providerRouting } }), /model_provider_routing_invalid/);
  }
  assert.throws(() => parseModelRoles({ canvasPlanner: { provider: 'other', id: 'shared', providerRouting: { sort: 'latency' } } }), /model_provider_routing_invalid/);
});

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { buildModels, parseExtensionSettings, shippedModelRoles, validateModels } from '../src/index.js';
import type { AimoModelsConfig } from '../src/index.js';

test('shipped roles resolve through the native Pi registry with providers-only production metadata and no Luna entry', async () => {
  const production = JSON.parse(await readFile(new URL('./fixtures/production-models.providers.json', import.meta.url), 'utf8')) as AimoModelsConfig;
  assert.equal(production.models, undefined);
  assert.equal(production.providers['openai-codex']!.models!.some(model => model.id === 'gpt-6-luna'), false);
  const extensions = parseExtensionSettings({ installed: [], defaultProfile: [] });
  let authChecks = 0;
  const built = buildModels(production, { roles: extensions.models, async resolveAuth(_signal, provider) {
    assert.equal(provider, 'openai-codex'); authChecks++; return { apiKey: 'offline-fixture' };
  } });
  await validateModels(built);
  for (const role of ['parent', 'compaction', 'classifier', 'visualReview'] as const) {
    const resolved = built.resolve(role), native = built.registry.getModel(resolved.provider, resolved.id);
    assert.ok(native); assert.equal(native.id, shippedModelRoles[role].id); assert.equal(built.health[role].available, true);
    assert.equal(resolved.provider, shippedModelRoles[role].provider); assert.equal(resolved.configRevision, built.configRevision);
  }
  assert.equal(built.parent.contextWindow, 800000);
  assert.ok(built.registry.getModel('openai-codex', 'gpt-6-luna')!.input.includes('image'));
  assert.equal(authChecks, 4);
  for (const role of ['workerFast', 'workerStrong'] as const) assert.equal(built.health[role].reason, 'model_role_missing');
});

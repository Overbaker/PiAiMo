// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { DurableModels } from '@aimo/durable-host';
import { durableWorkerCatalog, freezeWorkerConfig, selectedWorkerRole } from '../src/durable/worker-models.js';
const luna = { provider: 'openai-codex', id: 'gpt-6-luna' };
const flash = { provider: 'openrouter', id: 'deepseek/flash' };
const mimo = { provider: 'openrouter', id: 'xiaomi/mimo-pro' };
function fixture() {
  return { roles: { workerFast: luna, workerStrong: luna, workerDeepSeekFlash: flash, workerMimoPro: mimo },
    health: { workerFast: { available: true }, workerStrong: { available: true }, workerDeepSeekFlash: { available: true }, workerMimoPro: { available: false } } } as unknown as DurableModels;
}
test('Durable catalog deduplicates actual healthy worker roles and excludes unavailable credentials', () => {
  assert.deepEqual(durableWorkerCatalog(fixture()), { enabled: true, models: [luna, flash], defaultModel: luna });
});
test('worker selection freezes a copy and rejects unavailable or escaping overrides', () => {
  const catalog = durableWorkerCatalog(fixture());
  const input = { allowedModels: [flash] };
  const frozen = freezeWorkerConfig(catalog, input);
  input.allowedModels.length = 0;
  assert.deepEqual(frozen.allowedModels, [flash]);
  assert.throws(() => freezeWorkerConfig(catalog, { allowedModels: [mimo] }), /not configured/);
  assert.throws(() => freezeWorkerConfig(catalog, { allowedModels: [flash], lockedModel: luna }), /must belong/);
  assert.deepEqual(freezeWorkerConfig(catalog, { allowedModels: [] }), { allowedModels: [] });
});
test('generic worker uses selected model, explicit roles cannot escape frozen allowlist', () => {
  const models = fixture();
  const config = freezeWorkerConfig(durableWorkerCatalog(models), { allowedModels: [flash] });
  assert.equal(selectedWorkerRole(models, 'workerFast', config), 'workerDeepSeekFlash');
  assert.equal(selectedWorkerRole(models, 'workerStrong', config), 'workerDeepSeekFlash');
  assert.equal(selectedWorkerRole(models, 'workerMimoPro', config), undefined);
  assert.equal(selectedWorkerRole(models, 'workerFast', { allowedModels: [] }), undefined);
  models.health.workerDeepSeekFlash.available = false;
  assert.equal(selectedWorkerRole(models, 'workerFast', config), undefined);
});
test('locked model narrows all role choices without changing parent', () => {
  const models = fixture();
  assert.equal(selectedWorkerRole(models, 'workerStrong', { allowedModels: [luna, flash], lockedModel: flash }), 'workerDeepSeekFlash');
  assert.equal(selectedWorkerRole(models, 'workerFast'), 'workerFast');
});

test('authenticated HTTP worker catalog uses Durable roles rather than legacy policy', async () => {
  const { fixture: cloudFixture } = await import('./durable-conversations-fixture.js');
  const f = await cloudFixture();
  try {
    const expected = durableWorkerCatalog(fixture());
    f.ports.workerModels = () => expected;
    const response = await f.request('/worker-models');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), expected);
    const unauthenticated = await fetch(response.url);
    assert.equal(unauthenticated.status, 401);
  } finally { await f.close(); }
});

test('run admission persists selected workers and refuses unavailable models before submission', async () => {
  const { fixture: cloudFixture } = await import('./durable-conversations-fixture.js');
  const { DurableRuns } = await import('../src/durable/runs.js');
  const f = await cloudFixture();
  try {
    const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Worker selection', runtime: 'durable-1' });
    const board = f.service.createBoard(f.actor, f.project.projectId, 'Board');
    let submissions = 0, busy = false;
    const runs = new DurableRuns(f.service.services, {
      harness: { snapshot: async () => busy ? { run: {} } : {} }, host: { snapshot: {} }, receipts: { submit: async () => { submissions++; } },
    } as never, undefined, undefined, () => durableWorkerCatalog(fixture()));
    f.ports.runtimeStart.start = (context, id, input) => runs.start(context, id, input);
    const intent = { clientRequestId: 'chosen', intent: 'Work', boardId: board.boardId, expectedBoardRevision: 0,
      inputArtifactRefs: [], selectionRefs: [], annotations: [], workerConfig: { allowedModels: [flash] } };
    const receipt = await f.http.durable.submit(f.actor, conversation.conversationId, intent);
    const record = f.service.store.require<import('../src/records.js').RunRecord>('run', receipt.runId);
    assert.deepEqual(record.run.frozenInput.workerConfig, { allowedModels: [flash] });
    await assert.rejects(f.http.durable.submit(f.actor, conversation.conversationId, { ...intent, clientRequestId: 'bad', workerConfig: { allowedModels: [mimo] } }), /not configured/);
    assert.equal(submissions, 1);
    busy = true;
    await assert.rejects(f.http.durable.submit(f.actor, conversation.conversationId, { ...intent, clientRequestId: 'change', workerConfig: { allowedModels: [luna] } }), /frozen/);
    const continued = await f.http.durable.submit(f.actor, conversation.conversationId, { ...intent, clientRequestId: 'continue' });
    assert.equal(continued.runId, receipt.runId);
    assert.deepEqual(f.service.store.require<import('../src/records.js').RunRecord>('run', receipt.runId).run.frozenInput.workerConfig, { allowedModels: [flash] });
  } finally { await f.close(); }
});

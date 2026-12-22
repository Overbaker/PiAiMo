// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { BACKGROUND_CONTEXT, Harness, MemoryStorage, createModels, createRegistry } from '../../../packages/durable-host/test/pi-support.js';
import { captureFixture } from './capture-support.js';
import { semanticJobs } from '../src/ifc/semantic-job.js';
import { ifcSuggestions, type SemanticJob } from '../src/ifc/suggestions.js';
import { suggestInput } from '../src/ifc/suggest-input.js';

test('semantic escalation is a durable background task using sol medium, with audited usage and publication', async t => {
  const f = captureFixture(t), record = structuredClone(f.record); delete record.imageRef;
  record.selection.objects = record.selection.objects.slice(0, 1).map(({ tags: _tags, ...object }) => object);
  const input = suggestInput(record); let calls = 0;
  const semantic = semanticJobs(f.service, { models: {
    getModel: (provider: string, id: string) => { assert.equal(id, 'gpt-6-sol'); return { provider, id }; }, checkAuth: async () => true,
    completeSimple: async (_model: unknown, prompt: { messages: Array<{ content: Array<{ type: string }> }> }, options: { reasoning: string }) => {
      calls++; assert.equal(options.reasoning, 'medium'); assert.equal(prompt.messages[0]!.content.length, 1);
      return { stopReason: 'stop', usage: { input: 50, output: 25 }, content: [{ type: 'text', text: JSON.stringify({ objects: input.objects.map(object => ({ objectId: object.objectId, fingerprint: object.fingerprint, ifcClass: 'IfcColumn', name: 'Column', function: 'Support', psets: [], evidence: ['Layer'], confidence: 0.9, by: 'sol' })) }) }] };
    },
  } } as never);
  const registry = createRegistry(); registry.install(semantic.extension);
  const storage = new MemoryStorage(), harness = await Harness.open(storage, { models: createModels(), registry }, BACKGROUND_CONTEXT);
  try {
    const job: SemanticJob = { key: 'semantic-job', projectId: f.project.projectId, principalId: f.actor.principalId, areaId: f.area.areaId, record, parentRefs: [], input,
      groups: Object.fromEntries(input.objects.map(object => [object.fingerprint, [object.objectId]])), state: 'queued' };
    f.service.store.put('ifc_semantic_job', job.key, job);
    await semantic.schedule(harness)(job); harness.resume();
    const tasks = await storage.scanTasks({ kind: 'aimo.ifc-semantic' }, 10, undefined, BACKGROUND_CONTEXT); assert.equal(tasks.items.length, 1);
    const finished = await harness.waitForTask(tasks.items[0]!.id, BACKGROUND_CONTEXT);
    assert.equal(finished.state.outcome.status, 'completed'); assert.equal(calls, 1);
    assert.equal(ifcSuggestions(f.service).list(f.actor, f.project.projectId).length, 1);
    assert.equal(f.service.store.require<{ preset: string }>('ifc_semantic_usage', job.key).preset, 'semantic');
  } finally { await harness.close(BACKGROUND_CONTEXT); }
});

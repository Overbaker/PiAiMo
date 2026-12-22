// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { ViewCaptureRecord } from '@aimo/contracts';
import { objectFingerprint } from '../src/ifc/fingerprint.js';
import { suggestInput } from '../src/ifc/suggest-input.js';
import { consultSuggestions, parseSuggestions } from '../src/ifc/suggest-gate.js';

const record = JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/view-capture/v2-rhino-full.json', import.meta.url), 'utf8')) as ViewCaptureRecord;
const answer = (input = suggestInput(record), confidence = 0.9) => ({ text: JSON.stringify({ objects: input.objects.map(object => ({ objectId: object.objectId, fingerprint: object.fingerprint, ifcClass: 'IfcColumn', predefinedType: 'COLUMN', name: 'Column', function: 'Load bearing', confidence, evidence: ['Layer and dimensions'], psets: [], by: 'luna' })) }), model: 'scripted-luna', tokens: { input: 123, output: 45 } });

test('IFC fingerprints ignore identity and translation, retain units and round submillimetre noise', () => {
  const [a, b] = record.selection.objects;
  assert.equal(objectFingerprint(a!, record.units), objectFingerprint(b!, record.units));
  assert.notEqual(objectFingerprint(a!, record.units), objectFingerprint(a!, { model: 'Meters' }));
  const noisy = structuredClone(a!); noisy.bbox!.max.x += 0.1;
  assert.equal(objectFingerprint(a!, record.units), objectFingerprint(noisy, record.units));
});

test('IFC input contains no image and never exceeds 8KB with long UTF8 metadata', () => {
  const huge = structuredClone(record); huge.selection.objects = Array.from({ length: 200 }, (_, i) => ({ ...record.selection.objects[0]!, id: String(i), name: '柱'.repeat(512), layer: '图层'.repeat(512) }));
  const input = suggestInput(huge);
  assert.deepEqual(input.host, record.host);
  assert.deepEqual(input.objects[0]!.bboxDims, [600, 600, 4200]);
  assert.equal(input.objects[0]!.siblingsOnLayer.count, 199);
  assert.ok(input.objects[0]!.existingUserStrings['IFC.Class']);
  assert.ok(input.objects.length > 0 && input.objects.length < 200);
  assert.ok(Buffer.byteLength(JSON.stringify(input)) <= 8192);
  assert.equal(JSON.stringify(input).includes('imageRef'), false);
});

test('IFC fast gate records usage, rejects invalid catalog entries and escalates low confidence', async () => {
  const input = suggestInput(record);
  const result = await consultSuggestions(async () => answer(input), input);
  assert.equal(result.objects.length, 3); assert.equal(result.objects[0]!.confidence, 0.7, 'No metrics means bounded confidence'); assert.equal(result.outcome.model, 'scripted-luna'); assert.deepEqual(result.outcome.tokens, { input: 123, output: 45 }); assert.ok(result.outcome.latencyMs >= 0);
  assert.equal((await consultSuggestions(async () => answer(input, 0.6), input)).escalate, true);
  assert.equal(parseSuggestions(answer(input).text.replaceAll('IfcColumn', 'IfcInvented'), input, 'luna').length, 0);
  assert.equal(parseSuggestions(answer(input).text.replaceAll('COLUMN', 'WALL'), input, 'luna').length, 0);
  const partial = JSON.parse(answer(input).text); partial.objects[0].ifcClass = 'Invalid';
  assert.equal(parseSuggestions(JSON.stringify(partial), input, 'luna').length, 2);
});

test('IFC timeout discards late answers and escalates only above five objects', async () => {
  const input = suggestInput(record); let aborted = false;
  const port = async (_input: typeof input, signal: AbortSignal) => { signal.addEventListener('abort', () => { aborted = true; }); return new Promise<undefined>(() => {}); };
  const small = await consultSuggestions(port, input, 3, 5); assert.equal(small.outcome.reason, 'timeout'); assert.equal(small.escalate, false); assert.equal(aborted, true);
  const large = await consultSuggestions(port, input, 6, 5); assert.equal(large.escalate, true); assert.deepEqual(large.objects, []);
});

import { captureFixture } from './capture-support.js';
import { IfcSuggestions, type SemanticJob } from '../src/ifc/suggestions.js';
import { VIEW_CAPTURE_MEDIA_TYPE } from '../src/canvas/view-capture.js';
import { id } from '../src/store.js';

test('three semantic triggers deduplicate identical geometry, skip tagged objects, and force bypasses the request cache', async t => {
  const f = captureFixture(t), suggestions = new IfcSuggestions(f.service); let calls = 0;
  const record = structuredClone(f.record); record.selection.objects = Array.from({ length: 40 }, () => ({ id: id(), type: 'Brep', layer: 'Columns', name: 'Column', bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 600, y: 600, z: 4000 } } })); record.selection.total = 40;
  suggestions.configure({ fast: async input => { calls++; return answer(input); }, semantic: async (job: SemanticJob) => { calls++; await suggestions.complete(job.key, parseSuggestions(answer(job.input).text, job.input, 'sol')); } });
  const parent = f.service.artifacts.createManaged(f.project.projectId, undefined, 'record.json', JSON.stringify(record), 'json', VIEW_CAPTURE_MEDIA_TYPE, [], f.actor.principalId);
  const input = { actor: f.actor, projectId: f.project.projectId, areaId: f.area.areaId, record, parentRefs: [parent], trigger: 'capture' as const };
  await suggestions.trigger(input); assert.equal(calls, 1); assert.equal(suggestions.list(f.actor, f.project.projectId).length, 1);
  for (const trigger of ['objectRefs', 'added'] as const) await suggestions.trigger({ ...input, trigger });
  assert.equal(calls, 1);
  const otherArea = f.createArea(); await suggestions.trigger({ ...input, areaId: otherArea.areaId });
  assert.equal(calls, 1); assert.equal(suggestions.list(f.actor, f.project.projectId, otherArea.areaId).length, 1);
  await suggestions.trigger({ ...input, force: true }); assert.equal(calls, 2);
  record.selection.objects = record.selection.objects.map(object => ({ ...object, id: id(), tags: { 'IFC.Class': 'IfcColumn' } }));
  await suggestions.trigger(input); assert.equal(calls, 2);
});

test('annotation and Added trigger publish audit artifacts; human cache wins over a model', async t => {
  const f = captureFixture(t), suggestions = new IfcSuggestions(f.service); let calls = 0;
  suggestions.configure({ fast: async input => { calls++; return answer(input); } });
  const record = structuredClone(f.record); record.selection.objects = [{ id: id(), type: 'Brep', name: 'Column', layer: 'Columns' }]; record.selection.total = 1;
  for (const trigger of ['objectRefs', 'added'] as const) {
    record.selection.objects[0]!.id = id(); record.selection.objects[0]!.layer = trigger;
    const parent = f.service.artifacts.createManaged(f.project.projectId, undefined, 'record.json', JSON.stringify(record), 'json', VIEW_CAPTURE_MEDIA_TYPE, [], f.actor.principalId);
    await suggestions.trigger({ actor: f.actor, projectId: f.project.projectId, areaId: f.area.areaId, record, parentRefs: [parent], trigger });
  }
  assert.equal(calls, 2);
  const input = suggestInput(record), object = parseSuggestions(answer(input).text, input, 'luna')[0]!;
  suggestions.rememberHuman(f.actor, f.project.projectId, { schemaVersion: 'aimo/ifc-suggestion/v1', document: record.document, objects: [{ ...object, function: 'Human function' }] });
  record.selection.objects[0]!.id = id();
  await suggestions.trigger({ actor: f.actor, projectId: f.project.projectId, areaId: f.area.areaId, record, parentRefs: [], trigger: 'added', force: true });
  assert.equal(calls, 2);
  const list = suggestions.list(f.actor, f.project.projectId), last = list.at(-1)!;
  const stored = JSON.parse(readFileSync(f.service.artifacts.path(last.artifactRef), 'utf8'));
  assert.equal(stored.objects[0].function, 'Human function');
  assert.equal(f.service.artifacts.get(list[0]!.artifactRef).parentRefs.length, 1);
});

test('the fast port is never consulted for >20 objects or missing names/layers; invalid output does not write', async t => {
  const f = captureFixture(t), suggestions = new IfcSuggestions(f.service); let fast = 0, strong = 0;
  suggestions.configure({ fast: async () => { fast++; return { text: '{invalid' }; }, semantic: async job => { strong++; suggestions.failed(job.key, 'scripted failure'); } });
  const record = structuredClone(f.record); record.selection.objects = [{ id: id(), type: 'Brep', layer: '', name: '' }]; record.selection.total = 1;
  const base = { actor: f.actor, projectId: f.project.projectId, areaId: f.area.areaId, record, parentRefs: [], trigger: 'capture' as const };
  await suggestions.trigger(base); assert.equal(fast, 0); assert.equal(strong, 1);
  record.selection.objects[0]!.name = 'Column'; record.selection.objects[0]!.id = id();
  await suggestions.trigger(base); assert.equal(fast, 1); assert.equal(suggestions.list(f.actor, f.project.projectId).length, 0);
  assert.equal(f.service.store.all('execution').length, 0);
});

import { createDurableSuggestPort } from '../src/ifc/suggest-gate.js';
test('Durable fast port selects luna with minimal reasoning and returns scripted token usage', async () => {
  const input = suggestInput(record); let selected: string[] = [], reasoning: unknown;
  const port = createDurableSuggestPort({ models: {
    getModel: (provider: string, model: string) => { selected = [provider, model]; return { provider, id: model }; },
    checkAuth: async () => true,
    completeSimple: async (_model: unknown, prompt: { messages: Array<{ content: Array<{ type: string }> }> }, options: { reasoning: unknown }) => {
      reasoning = options.reasoning; assert.equal(prompt.messages[0]!.content.length, 1); assert.equal(prompt.messages[0]!.content[0]!.type, 'text');
      return { stopReason: 'stop', content: [{ type: 'text', text: answer(input).text }], usage: { input: 123, output: 45 } };
    },
  } } as never);
  const result = await port(input, new AbortController().signal);
  assert.deepEqual(selected, ['openai-codex', 'gpt-6-luna']); assert.equal(reasoning, 'minimal'); assert.equal(result!.tokens!.input, 123);
});

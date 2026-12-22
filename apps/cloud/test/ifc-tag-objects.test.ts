// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CapabilityCatalog, DiscoveryResult, ExecutionResult, OperationCall, TargetAddress } from '@aimo/contracts';
import type { ExecutionRecord } from '../src/records.js';
import { CanvasDocumentActions } from '../src/canvas/document-actions.js';
import { reverseTags } from '../src/ifc/tag-objects.js';
import { CloudError, id, now } from '../src/store.js';
import { captureFixture } from './capture-support.js';

function tagsFixture(t: Parameters<typeof captureFixture>[0], role = 'edit', change = false, onRead?: () => void, atomic = false) {
  const f = captureFixture(t), actions = new CanvasDocumentActions(f.service), source: TargetAddress = { kind: 'host_selector', ...f.record.document, targetKind: 'Rhino', scope: 'RhinoDocument', targetGeneration: 7 };
  const conversation = f.service.createConversation(f.actor, f.project.projectId, { title: 'Tags' });
  f.service.store.put('working_set', conversation.conversationId, { conversationId: conversation.conversationId, revision: 0, routingMode: 'auto', entries: [{ entryId: 'scope', target: source, role, label: 'Document', provenance: 'explicit' }], updatedAt: now() });
  const ids = [id(), id()], values: Record<string, Record<string, string>> = { [ids[0]!]: { 'IFC.Name': 'Previous', 'Other': 'untouched' }, [ids[1]!]: {} };
  const writes: OperationCall[][] = []; let generation = 7;
  const operations: CapabilityCatalog['operations'] = ['query_objects', 'get_objects_info', 'update_object_attributes', 'select_objects'].map(name => ({ name, version: name === 'update_object_attributes' ? '1.0.0' : '1.1.0', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', mutability: name === 'update_object_attributes' ? 'mutating' : 'read_only', description: name, parameterSchema: { type: 'object' }, resultSchema: { type: 'object' }, fileParameterPointers: [] }));
  if (atomic) operations.push({ ...operations[2]!, name: 'set_object_user_strings' });
  t.mock.method(f.service.devices, 'discover', async (): Promise<DiscoveryResult> => ({ targets: { deviceId: f.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target: { ...source, targetGeneration: generation } as TargetAddress, availability: 'Ready', displayName: 'Doc', observation: { state: 'available', observedAt: now() } }] }, capabilities: { deviceId: f.deviceId, catalogHash: 'sha256:' + 'a'.repeat(64), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations, codeLanes: [], supportsHostContinuation: false } }));
  t.mock.method(f.service.devices, 'submit', execution => {
    const call = execution.submit.operationOrCode; let body: unknown;
    if (call.kind === 'operation' && call.name === 'query_objects') {
      const found = (call.parameters.Ids as string[]).filter(objectId => values[objectId]); body = { Objects: found.map(Id => ({ Id, ObjectType: 'Brep', Name: 'Created column', Layer: 'Columns', ...(call.parameters.IncludeUserStrings ? { UserStrings: values[Id] } : {}) })), TotalCount: found.length, Truncated: false };
    } else if (call.kind === 'operation' && call.name === 'get_objects_info') {
      body = { Objects: (call.parameters.Ids as string[]).map(Id => ({ Id, UserStrings: structuredClone(values[Id]) })), HasMore: false };
      if (change) generation++; onRead?.();
    } else if (call.kind === 'operation' && call.name === 'set_object_user_strings') {
      const items = call.parameters.Items as Array<{ Id: string; Set: Record<string, string>; Delete: string[]; ExpectedPrevious?: Record<string, string>; ExpectedAbsent?: string[] }>;
      assert.equal(call.expectedGeneration, generation);
      assert.ok(items.every(item => values[item.Id]));
      const conflicts = items.filter(item => Object.entries(item.ExpectedPrevious ?? {}).some(([key, value]) => (values[item.Id]![key] ?? null) !== value) || item.ExpectedAbsent?.some(key => values[item.Id]![key] !== undefined));
      if (conflicts.length) throw new CloudError(409, 'tag_objects_conflict', 'conflict', '对象标签已更改 / Object tags changed: ' + conflicts.map(item => item.Id).join(', '));
      const Previous = items.map(item => ({ ObjectId: item.Id, Values: Object.fromEntries([...Object.keys(item.Set), ...item.Delete].map(key => [key, values[item.Id]![key] ?? null])) }));
      writes.push([call]);
      for (const item of items) { Object.assign(values[item.Id]!, item.Set); for (const key of item.Delete) delete values[item.Id]![key]; }
      body = { Written: items.length, Previous };
    } else if (call.kind === 'sequence') {
      const steps = call.steps as OperationCall[];
      assert.ok(steps.every(step => step.expectedGeneration === generation));
      if (steps[0]!.name === 'select_objects') body = { Ok: true, Reports: [{ Success: true, Payload: { SelectedCount: (steps[0]!.parameters.Ids as string[]).length } }] };
      else {
        writes.push(steps);
        for (const step of steps) {
          assert.equal(step.name, 'update_object_attributes'); const patch = step.parameters.Patch as { SetUserStrings?: Record<string, string>; DeleteUserStrings?: string[] };
          assert.ok(Object.values(patch.SetUserStrings ?? {}).every(value => value.trim()));
          Object.assign(values[String(step.parameters.Id)]!, patch.SetUserStrings);
          for (const key of patch.DeleteUserStrings ?? []) delete values[String(step.parameters.Id)]![key];
        }
        body = { Ok: true, Reports: steps.map(() => ({ Success: true, Payload: { Updated: true } })) };
      }
    } else throw Error('Unexpected host operation');
    const ref = f.service.artifacts.createManaged(f.project.projectId, execution.submit.runId, 'result.json', JSON.stringify(body), 'json', 'application/json');
    f.service.store.put('artifact', ref.artifactId + ':1', { ...f.service.artifacts.get(ref), sourceExecutionId: execution.submit.executionId });
    const result: ExecutionResult = { sourceEvidence: 'router_response', snapshot: { executionId: execution.submit.executionId, revision: 1, dispatchState: 'terminal', cancelState: 'none', outcome: 'succeeded', resultCompleteness: 'complete', targetObservation: { state: 'available', observedAt: now() }, artifactRefs: [ref] }, report: { success: true, status: 'succeeded', code: '', summary: 'Scripted', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: [], dataArtifactRef: ref } };
    f.service.store.put('execution', execution.submit.executionId, { ...execution, sent: true, result, snapshot: result.snapshot });
  });
  t.mock.method(f.service.devices, 'wait', async executionId => f.service.store.require<ExecutionRecord>('execution', executionId).result!);
  const request = { clientRequestId: 'tags', action: 'tag_objects' as const, target: source, tags: ids.slice(0, 1).map(objectId => ({ objectId, set: { 'IFC.Class': 'IfcColumn', 'IFC.Name': 'New' } })) };
  return { ...f, actions, source, ids, values, writes, request, conversation };
}

test('tag_objects requires edit role before any host call', async t => {
  const f = tagsFixture(t, 'reference');
  await assert.rejects(f.actions.execute(f.actor, f.project.projectId, f.request), error => error instanceof CloudError && error.error.code === 'tag_objects_edit_required');
  assert.equal(f.service.store.all('execution').length, 0); assert.equal(f.writes.length, 0);
});

test('tag_objects rejects a generation change between read and write with zero writes', async t => {
  const f = tagsFixture(t, 'edit', true);
  await assert.rejects(f.actions.execute(f.actor, f.project.projectId, f.request), error => error instanceof CloudError && error.error.code === 'tag_objects_document_changed');
  assert.equal(f.writes.length, 0); assert.equal(f.values[f.ids[0]!]!['IFC.Name'], 'Previous');
});

test('tag_objects stores previous values, emits one write sequence, deduplicates and reverses absent keys by deletion', async t => {
  const f = tagsFixture(t);
  const receipt = await f.actions.execute(f.actor, f.project.projectId, f.request);
  assert.equal(receipt.written, 1); assert.deepEqual(receipt.missing, []); assert.equal(f.writes.length, 1); assert.equal(f.writes[0]!.length, 1);
  assert.deepEqual(receipt.previous![0]!.values, { 'IFC.Class': null, 'IFC.Name': 'Previous' });
  assert.deepEqual(await f.actions.execute(f.actor, f.project.projectId, f.request), receipt); assert.equal(f.writes.length, 1);
  await f.actions.execute(f.actor, f.project.projectId, { ...f.request, clientRequestId: 'undo', tags: reverseTags(receipt.previous!) });
  assert.equal(f.writes.length, 2); assert.deepEqual(f.values[f.ids[0]!], { 'IFC.Name': 'Previous', Other: 'untouched' }); assert.deepEqual(f.values[f.ids[1]!], {});
});

test('no-image restore rejects out-of-record IDs and selectionOnly sends only a selection sequence', async t => {
  const f = tagsFixture(t), record = { ...f.record, selection: { objects: f.ids.map(id => ({ id, type: 'Brep', name: '', layer: '' })), total: 2, truncated: false } };
  const ref = f.service.artifacts.createManaged(f.project.projectId, undefined, 'capture.json', JSON.stringify(record), 'json', 'application/vnd.aimo.view-capture+json', [], f.actor.principalId);
  const request = { clientRequestId: 'restore', action: 'view_restore' as const, target: f.source, artifactRef: ref, objectIds: [id()], selectionOnly: true };
  await assert.rejects(f.actions.execute(f.actor, f.project.projectId, request), error => error instanceof CloudError && error.status === 400);
  const receipt = await f.actions.execute(f.actor, f.project.projectId, { ...request, objectIds: [f.ids[0]!] });
  assert.deepEqual(receipt.restore, { selected: 1, missing: [] }); assert.equal(receipt.operation.name, 'select_objects'); assert.equal(f.writes.length, 0);
});

import { IfcTagWrites } from '../src/ifc/tag-writes.js';
import { objectFingerprint } from '../src/ifc/fingerprint.js';
import { suggestInput } from '../src/ifc/suggest-input.js';

test('yolo writes retain agent authorship and a ten minute undo window; ask never writes', async t => {
  const f = tagsFixture(t, 'edit', false, undefined, true), writes = new IfcTagWrites(f.service, f.actions);
  const area = f.areas.read(f.actor, f.area.areaId); area.discussionRefs = [f.conversation.conversationId]; f.service.store.put('canvas_task_area', area.areaId, area);
  const object = { id: f.ids[0]!, type: 'Brep', name: 'Column', layer: 'Columns', tags: { ...f.values[f.ids[0]!] } };
  const record = { ...f.record, selection: { objects: [object], total: 1, truncated: false } };
  const job = { key: 'job', projectId: f.project.projectId, principalId: f.actor.principalId, areaId: f.area.areaId, record, input: suggestInput(record), parentRefs: [], groups: {}, state: 'queued' as const };
  const suggestion = { objectId: object.id, fingerprint: objectFingerprint(object, record.units), ifcClass: 'IfcColumn' as const, name: 'Column', function: 'Support', psets: [], confidence: 0.9, evidence: [], by: 'luna' as const };
  const ref = { artifactId: 'suggestion', version: 1 };
  await assert.rejects(writes.apply(job, ref, [suggestion]), error => error instanceof CloudError && error.error.code === 'ifc_approval_required'); assert.equal(f.writes.length, 0);
  area.draft.approvalMode = 'yolo'; f.service.store.put('canvas_task_area', area.areaId, area);
  const result = await writes.apply(job, ref, [suggestion]); assert.equal(result.receipt.written, 1); assert.ok(Date.parse(result.undoUntil) - Date.now() <= 600_000);
  const journal = f.service.store.require<{ author: { kind: string }; undoUntil: string }>('ifc_agent_write', 'suggestion:1'); assert.equal(journal.author.kind, 'agent');
  assert.equal(f.values[object.id]!['AiMo.Tag.Source'], 'luna');
  await writes.undo(f.actor, f.project.projectId, ref, 'undo-yolo'); assert.deepEqual(f.values[object.id], { 'IFC.Name': 'Previous', Other: 'untouched' });
});

test('switching yolo to ask while reading old values refuses automatic writes', async t => {
  let change = () => {};
  const f = tagsFixture(t, 'edit', false, () => change(), true), writes = new IfcTagWrites(f.service, f.actions);
  const area = f.areas.read(f.actor, f.area.areaId); area.discussionRefs = [f.conversation.conversationId]; area.draft.approvalMode = 'yolo'; f.service.store.put('canvas_task_area', area.areaId, area);
  change = () => { area.draft.approvalMode = 'ask'; f.service.store.put('canvas_task_area', area.areaId, area); };
  const object = { id: f.ids[0]!, type: 'Brep', name: 'Column', layer: 'Columns', tags: { ...f.values[f.ids[0]!] } }, record = { ...f.record, selection: { objects: [object], total: 1, truncated: false } };
  const job = { key: 'race', projectId: f.project.projectId, principalId: f.actor.principalId, areaId: area.areaId, record, parentRefs: [], input: suggestInput(record), groups: {}, state: 'queued' as const };
  await assert.rejects(writes.apply(job, { artifactId: 'race', version: 1 }, [{ objectId: object.id, fingerprint: objectFingerprint(object), ifcClass: 'IfcColumn', name: 'Column', function: 'Support', psets: [], confidence: 0.9, evidence: [], by: 'luna' }]), error => error instanceof CloudError && error.error.code === 'ifc_approval_required');
  assert.equal(f.writes.length, 0);
});

test('terminal run projection triggers Added-object suggestions even without delivered cards', async t => {
  const f = tagsFixture(t); await f.actions.execute(f.actor, f.project.projectId, f.request);
  const executions = f.service.store.all<ExecutionRecord>('execution'), execution = executions.at(-1)!;
  execution.result!.report!.effects = { createdIds: [f.ids[0]!], createdCount: 1 } as never; f.service.store.put('execution', execution.submit.executionId, execution);
  const area = f.areas.read(f.actor, f.area.areaId); area.runRefs = [execution.submit.runId]; f.service.store.put('canvas_task_area', area.areaId, area);
  let suggested = 0; f.service.devices.captureEffects = value => { assert.equal(value.submit.executionId, execution.submit.executionId); suggested++; };
  f.areas.read(f.actor, area.areaId); assert.equal(suggested, 1);
});

import { ifcSuggestions } from '../src/ifc/suggestions.js';
test('Added objects are read and suggested without requiring a viewport or changing host objects', async t => {
  const f = tagsFixture(t); await f.actions.execute(f.actor, f.project.projectId, f.request);
  const execution = f.service.store.all<ExecutionRecord>('execution').at(-1)!, addedId = id(); f.values[addedId] = {};
  execution.result!.report!.effects = { createdIds: [addedId], createdCount: 1 } as never;
  const area = f.areas.read(f.actor, f.area.areaId); area.runRefs = [execution.submit.runId]; f.service.store.put('canvas_task_area', area.areaId, area);
  let calls = 0;
  ifcSuggestions(f.service).configure({ fast: async input => {
    calls++; assert.deepEqual(input.objects.map(object => object.objectId), [addedId]);
    return { text: JSON.stringify({ objects: input.objects.map(object => ({ objectId: object.objectId, fingerprint: object.fingerprint, ifcClass: 'IfcColumn', name: 'Column', function: 'Support', psets: [], evidence: ['Layer'], confidence: 0.9, by: 'luna' })) }) };
  } });
  await f.actions.suggestAdded(execution);
  for (let count = 0; count < 20 && !ifcSuggestions(f.service).list(f.actor, f.project.projectId).length; count++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1); assert.equal(ifcSuggestions(f.service).list(f.actor, f.project.projectId).length, 1); assert.equal(f.writes.length, 1);
  await f.actions.suggestAdded(execution); assert.equal(calls, 1);
});

test('multi-object writes fail closed until an atomic host batch capability is available', async t => {
  const f = tagsFixture(t);
  await assert.rejects(f.actions.execute(f.actor, f.project.projectId, { ...f.request, tags: f.ids.map(objectId => ({ objectId, set: { 'IFC.Class': 'IfcColumn' } })) }), error => error instanceof CloudError && error.error.code === 'tag_objects_atomic_unavailable');
  assert.equal(f.writes.length, 0);
});

for (const change of [false, true]) test(`atomic tag capability writes one call, returns previous, and reverses (generation change=${change})`, async t => {
  const f = tagsFixture(t, 'edit', change, undefined, true);
  const tags = f.ids.map(objectId => ({ objectId, set: { 'IFC.Class': 'IfcColumn', 'IFC.Name': 'New' } }));
  if (change) {
    await assert.rejects(f.actions.execute(f.actor, f.project.projectId, { ...f.request, tags }), error => error instanceof CloudError && error.error.code === 'tag_objects_document_changed');
    assert.equal(f.writes.length, 0); return;
  }
  const receipt = await f.actions.execute(f.actor, f.project.projectId, { ...f.request, tags });
  assert.equal(receipt.written, 2); assert.equal(receipt.operation.name, 'set_object_user_strings');
  assert.equal(f.writes.length, 1); assert.equal(f.writes[0]!.length, 1);
  assert.equal(receipt.previous![0]!.values['IFC.Name'], 'Previous');
  await f.actions.execute(f.actor, f.project.projectId, { ...f.request, clientRequestId: 'atomic-undo', tags: reverseTags(receipt.previous!) });
  assert.deepEqual(f.values[f.ids[0]!], { 'IFC.Name': 'Previous', Other: 'untouched' }); assert.deepEqual(f.values[f.ids[1]!], {});
});
test('atomic tagging rejects any missing object before writes', async t => {
  const f = tagsFixture(t, 'edit', false, undefined, true);
  await assert.rejects(f.actions.execute(f.actor, f.project.projectId, { ...f.request, tags: [...f.request.tags, { objectId: id(), set: { 'IFC.Class': 'IfcColumn' } }] }), error => error instanceof CloudError && error.error.code === 'tag_objects_missing');
  assert.equal(f.writes.length, 0);
});

import { CloudHttp } from '../src/http.js';
import { readFileSync } from 'node:fs';
test('IFC HTTP accept, undo, dismiss and retry persist shared status and receipts', async t => {
  const f = tagsFixture(t, 'edit', false, undefined, true);
  const service = ifcSuggestions(f.service);
  const record = { ...f.record, selection: { total: 2, truncated: false, objects: f.ids.map(id => ({ id, type: 'Brep', name: 'Column', layer: 'Columns' })) } };
  service.configure({ fast: async input => ({ text: JSON.stringify({ objects: input.objects.map(object => ({ objectId: object.objectId, fingerprint: object.fingerprint, ifcClass: 'IfcColumn', name: 'Column', function: 'Support', psets: [], confidence: 0.9, evidence: ['Layer'], by: 'luna' })) }) }) });
  const parent = f.service.artifacts.createManaged(f.project.projectId, undefined, 'capture.json', JSON.stringify(record), 'json', 'application/vnd.aimo.view-capture+json', [], f.actor.principalId);
  await service.trigger({ actor: f.actor, projectId: f.project.projectId, areaId: f.area.areaId, record, parentRefs: [parent], trigger: 'capture' });
  const published = service.list(f.actor, f.project.projectId)[0]!, suggestion = JSON.parse(readFileSync(f.service.artifacts.path(published.artifactRef), 'utf8'));
  const http = new CloudHttp(f.service, { publicUrl: 'http://localhost', designWorkflows: true }); await http.listen(0);
  const address = http.server.address(); if (!address || typeof address === 'string') throw Error('address');
  const path = `http://127.0.0.1:${address.port}/api/v1/projects/${f.project.projectId}/ifc-suggestions`;
  const headers = { cookie: 'aimo_session=' + f.actor.sessionId, 'x-csrf-token': f.actor.csrfToken, 'content-type': 'application/json' };
  const post = (suffix: string, input: unknown) => fetch(path + suffix, { method: 'POST', headers, body: JSON.stringify(input) });
  try {
    const input = { artifactRef: published.artifactRef, clientRequestId: 'human-http', objects: suggestion.objects.map((object: object) => ({ ...object, function: 'Human edited support' })) };
    const invalid = await post('/accept', { ...input, objects: suggestion.objects.map((object: object) => ({ ...object, objectId: id() })) });
    assert.equal(invalid.status, 400); assert.equal(f.writes.length, 0);
    const [accepted, concurrent] = await Promise.all([post('/accept', input), post('/accept', { ...input, clientRequestId: 'other-tab' })]);
    assert.equal(accepted.status, 200, await accepted.clone().text()); assert.equal(concurrent.status, 200, await concurrent.clone().text());
    const receipt = await accepted.json() as { written: number }; assert.equal(receipt.written, 2); assert.equal(f.writes.length, 1);
    const list = await (await fetch(path + '?areaId=' + f.area.areaId, { headers })).json() as { suggestions: Array<{ state: string; author: string; receipt: { previous: unknown[] } }> };
    assert.equal(service.list(f.actor, f.project.projectId)[0]!.objects?.[0]?.function, 'Human edited support');
    assert.equal(list.suggestions[0]!.state, 'written'); assert.equal(list.suggestions[0]!.author, 'human'); assert.equal(list.suggestions[0]!.receipt.previous.length, 2);
    assert.equal((await post('/undo', { artifactRef: published.artifactRef, clientRequestId: 'human-undo' })).status, 200);
    assert.equal(service.list(f.actor, f.project.projectId)[0]!.state, 'suggested'); assert.deepEqual(f.values[f.ids[0]!], { 'IFC.Name': 'Previous', Other: 'untouched' });
    assert.equal((await post('/dismiss', { artifactRef: published.artifactRef })).status, 204); assert.equal(service.list(f.actor, f.project.projectId)[0]!.state, 'dismissed');
    assert.equal((await post('/retry', { artifactRef: published.artifactRef })).status, 204);
    assert.ok(service.list(f.actor, f.project.projectId).some(entry => entry.state === 'suggested'));
  } finally { http.server.closeAllConnections(); await new Promise<void>(resolve => http.server.close(() => resolve())); }
});

function yoloJob(f: ReturnType<typeof tagsFixture>, key: string) {
  const area = f.areas.read(f.actor, f.area.areaId); area.discussionRefs = [f.conversation.conversationId]; area.draft.approvalMode = 'yolo'; f.service.store.put('canvas_task_area', area.areaId, area);
  const object = { id: f.ids[0]!, type: 'Brep', name: 'Column', layer: 'Columns', tags: { ...f.values[f.ids[0]!] } };
  const record = { ...f.record, selection: { objects: [object], total: 1, truncated: false } };
  const job = { key, projectId: f.project.projectId, principalId: f.actor.principalId, areaId: area.areaId, record, input: suggestInput(record), parentRefs: [], groups: {}, state: 'queued' as const };
  const suggestion = { objectId: object.id, fingerprint: objectFingerprint(object, record.units), ifcClass: 'IfcColumn' as const, name: 'Column', function: 'Support', psets: [], confidence: 0.9, evidence: [], by: 'luna' as const };
  return { job, suggestion, ref: { artifactId: key, version: 1 } };
}

test('delayed yolo skips objects classified by a human since the snapshot', async t => {
  const f = tagsFixture(t, 'edit', false, undefined, true), writes = new IfcTagWrites(f.service, f.actions), input = yoloJob(f, 'new-human-tags');
  f.values[f.ids[0]!]!['IFC.Class'] = 'IfcBeam';
  const result = await writes.apply(input.job, input.ref, [input.suggestion]);
  assert.equal(f.writes.length, 0); assert.equal(f.values[f.ids[0]!]!['IFC.Class'], 'IfcBeam');
  assert.equal(result.receipt.written, 0);
  assert.deepEqual((result as unknown as { skipped: string[] }).skipped, [f.ids[0]]);
});

test('undo refuses intervening edits with a bilingual conflict naming changed objects', async t => {
  const f = tagsFixture(t, 'edit', false, undefined, true), writes = new IfcTagWrites(f.service, f.actions), input = yoloJob(f, 'guarded-undo');
  await writes.apply(input.job, input.ref, [input.suggestion]);
  f.values[f.ids[0]!]!['IFC.Name'] = 'Human name';
  await assert.rejects(writes.undo(f.actor, f.project.projectId, input.ref, 'undo-conflict'), error => error instanceof CloudError && error.error.code === 'tag_objects_conflict' && error.message.includes(f.ids[0]!) && /[\u4e00-\u9fff]/.test(error.message));
  assert.equal(f.values[f.ids[0]!]!['IFC.Name'], 'Human name'); assert.equal(f.writes.length, 1);
});

test('publication replay recovers a host write after losing its agent journal receipt', async t => {
  const f = tagsFixture(t, 'edit', false, undefined, true), writes = new IfcTagWrites(f.service, f.actions), { job, suggestion } = yoloJob(f, 'crash-replay');
  const service = ifcSuggestions(f.service);
  const persisted = { ...job, groups: { [suggestion.fingerprint]: [suggestion.objectId] } };
  f.service.store.put('ifc_semantic_job', job.key, persisted);
  service.configure({ apply: (job, ref, values) => writes.apply(job, ref, values) });
  const put = f.service.store.put.bind(f.service.store); let crash = true;
  t.mock.method(f.service.store, 'put', (bucket, key, value) => {
    if (bucket === 'ifc_agent_write' && (value as { receipt?: unknown }).receipt && crash) { crash = false; throw Error('simulated journal failure'); }
    return put(bucket, key, value);
  });
  await assert.rejects(service.complete(job.key, [suggestion]), /simulated journal failure/);
  assert.equal(f.writes.length, 1);
  assert.notEqual(f.service.store.require<{ state: string }>('ifc_semantic_job', job.key).state, 'ready');
  await service.complete(job.key, [suggestion]);
  const published = service.list(f.actor, f.project.projectId)[0]!;
  assert.equal(published.state, 'written'); assert.equal(published.author, 'agent'); assert.equal(published.receipt?.written, 1); assert.ok(published.undoUntil);
  assert.equal(f.writes.length, 1); assert.equal(f.service.store.require<{ state: string }>('ifc_semantic_job', job.key).state, 'ready');
  await writes.undo(f.actor, f.project.projectId, published.artifactRef, 'recovered-undo');
  assert.deepEqual(f.values[f.ids[0]!], { 'IFC.Name': 'Previous', Other: 'untouched' });
});

test('host expected-previous comparison closes the read-to-dispatch race atomically', async t => {
  let change = () => {};
  const f = tagsFixture(t, 'edit', false, () => change(), true), writes = new IfcTagWrites(f.service, f.actions), input = yoloJob(f, 'dispatch-race');
  change = () => { f.values[f.ids[0]!]!['IFC.Name'] = 'New human value'; };
  await assert.rejects(writes.apply(input.job, input.ref, [input.suggestion]), error => error instanceof CloudError && error.error.code === 'tag_objects_conflict');
  assert.equal(f.writes.length, 0); assert.equal(f.values[f.ids[0]!]!['IFC.Name'], 'New human value');
});

test('guarded host wire represents absence separately from the schema string map', async () => {
  const { tagWrite } = await import('../src/ifc/tag-objects.js');
  const objectId = id(), call = tagWrite([{ objectId, set: { 'IFC.Class': 'IfcColumn' } }], true,
    [{ objectId, values: { 'IFC.Class': null, 'IFC.Name': 'old' } }], true);
  assert.equal(call.kind, 'operation');
  if (call.kind !== 'operation') throw Error('atomic');
  assert.deepEqual(call.parameters.Items, [{ Id: objectId, Set: { 'IFC.Class': 'IfcColumn' }, Delete: [], ExpectedPrevious: { 'IFC.Name': 'old' }, ExpectedAbsent: ['IFC.Class'], MatchAllTags: true }]);
});

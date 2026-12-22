// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { groupIfcSuggestions, changeIfcClass, ifcTagPatches, undoIfcPatches, ifcFailure, IfcTags, type IfcObject, type IfcTagEntry, type IfcTagActions } from '../src/design-canvas/ifc-tags.js';
import { ApiFailure } from '../src/api.js';
const column: IfcObject = { objectId: '11111111-2222-4333-8444-555555555555', fingerprint: `sha256:${'a'.repeat(64)}`, ifcClass: 'IfcColumn', predefinedType: 'COLUMN', name: 'A1', function: 'Support', psets: [{ pset: 'Pset_ColumnCommon', property: 'LoadBearing', value: 'true' }], confidence: .9, evidence: ['Layer'], by: 'luna' };
test('groups and edited classes stay inside the frozen class list', () => {
  assert.equal(groupIfcSuggestions([column, { ...column, objectId: 'other' }]).get('IfcColumn')?.length, 2);
  assert.throws(() => changeIfcClass(column, 'IfcMadeUp'));
  const wall = changeIfcClass(column, 'IfcWall'); assert.equal(wall.predefinedType, 'NOTDEFINED'); assert.deepEqual(wall.psets, []);
});
test('tag writes have human attribution, omit blanks and undo deletes previously absent keys', () => {
  const patches = ifcTagPatches([{ ...column, name: '' }]);
  assert.equal(patches[0].set['AiMo.Tag.Source'], 'human'); assert.equal(patches[0].set['IFC.Name'], undefined);
  assert.equal(patches[0].set['Pset_ColumnCommon.LoadBearing'], 'true');
  assert.deepEqual(undoIfcPatches([{ objectId: column.objectId, values: { 'IFC.Class': 'IfcWall', 'IFC.Name': null } }]), [{ objectId: column.objectId, set: { 'IFC.Class': 'IfcWall' }, delete: ['IFC.Name'] }]);
});
test('rendering ask and server-written yolo badges never writes on its own', () => {
  const actions = new Proxy({}, { get: () => () => { throw Error('Unexpected host write'); } }) as IfcTagActions;
  const entry = { id: 's', suggestion: { objects: [column] }, status: 'suggested' } as IfcTagEntry;
  assert.match(renderToStaticMarkup(h(IfcTags, { entry, actions })), /IFC 建议 1/);
  assert.match(renderToStaticMarkup(h(IfcTags, { entry: { ...entry, status: 'written', author: 'agent' }, actions })), /IFC 已写入 1 · AI/);
});
test('host write failures have actionable localized recovery', () => {
  const failure = (code: string) => ifcFailure(new ApiFailure(409, { code } as never));
  assert.equal(failure('tag_objects_edit_required').action, 'edit');
  assert.equal(failure('target_generation_changed').action, 'refresh');
  assert.match(failure('document_closed').message, /文档未打开/);
  assert.equal(failure('worker_failed').action, 'retry');
});

test('drawer groups, edits and writes only on accept; yolo undo expires after ten minutes', async () => {
  const { componentHooks, findElements } = await import('./component-hooks.js');
  let received: IfcObject[] | undefined, writes = 0, undo = 0;
  const actions: IfcTagActions = { accept: async (_, objects) => { writes++; received = objects; }, dismiss: async () => {}, resuggest: async () => {}, undo: async () => { undo++; }, addEditable: async () => {}, refresh: async () => {} };
  let entry = { id: 's', suggestion: { objects: [column] }, status: 'suggested' } as IfcTagEntry;
  const view = componentHooks(() => IfcTags({ entry, actions }));
  const button = (label: string) => findElements(view.render(), node => node.type === 'button' && node.props.children === label)[0]!;
  button('IFC 建议 1').props.onClick();
  assert.equal(writes, 0);
  assert.equal(findElements(view.render(), node => node.type === 'fieldset').length, 1);
  const select = findElements(view.render(), node => node.type === 'select')[0]!;
  select.props.onChange({ target: { value: 'IfcWall' } });
  button('接受全部').props.onClick(); assert.equal(writes, 1); assert.equal(received?.[0]?.ifcClass, 'IfcWall');
  assert.equal(button('写入中…').props.disabled, true);
  await new Promise(resolve => setImmediate(resolve));
  entry = { ...entry, status: 'written', author: 'agent', writtenAt: new Date().toISOString(), previous: [{ objectId: column.objectId, values: { 'IFC.Class': null } }] };
  button('撤销写入').props.onClick(); assert.equal(undo, 1);
  await new Promise(resolve => setImmediate(resolve));
  entry = { ...entry, writtenAt: new Date(Date.now() - 601_000).toISOString() };
  assert.equal(findElements(view.render(), node => node.type === 'button' && node.props.children === '撤销写入').length, 0);
});
test('closed documents disable acceptance and editing failures offer the explicit edit-role action', async () => {
  const { componentHooks, findElements } = await import('./component-hooks.js');
  const actions = { accept: async () => { throw new ApiFailure(409, { code: 'tag_objects_edit_required' } as never); } } as IfcTagActions;
  const entry = { id: 's', suggestion: { objects: [column] }, status: 'suggested' } as IfcTagEntry;
  let documentOpen = false;
  const view = componentHooks(() => IfcTags({ entry, actions, documentOpen }));
  findElements(view.render(), node => node.type === 'button')[0]!.props.onClick();
  const accept = () => findElements(view.render(), node => node.type === 'button' && node.props.children === '接受全部')[0]!;
  assert.equal(accept().props.disabled, true);
  documentOpen = true; accept().props.onClick(); await new Promise(resolve => setImmediate(resolve));
  assert.match(renderToStaticMarkup(view.render() as any), /加入为可编辑/);
});

test('accept and undo dispatch tag_objects through the observed host document action', async () => {
  const { writeIfcTags, undoIfcTags } = await import('../src/design-canvas/ifc-tags.js');
  const target = { kind: 'host_selector', deviceId: 'd', hostInstanceId: 'h', documentId: 'doc', targetKind: 'Rhino', scope: 'RhinoDocument', targetGeneration: 1 };
  const requests: any[] = [];
  const controller = { state: { devices: [{ deviceId: 'd', connectionState: 'online' }], targetLists: [{ deviceId: 'd', targets: [{ target, availability: 'Ready' }] }] }, documentAction: async (...args: unknown[]) => { requests.push(args); return { written: 1 }; } };
  const entry = { id: 's', suggestion: { document: { deviceId: 'd', hostInstanceId: 'h', documentId: 'doc', targetKind: 'Rhino' }, objects: [column] }, status: 'suggested' } as IfcTagEntry;
  await writeIfcTags(controller as never, 'a', entry, [column]);
  assert.equal(requests[0][1], 'tag_objects'); assert.equal(requests[0][2].tags[0].set['IFC.Class'], 'IfcColumn');
  const written = { ...entry, writtenAt: new Date().toISOString(), previous: [{ objectId: column.objectId, values: { 'IFC.Class': null } }] };
  await undoIfcTags(controller as never, 'a', written);
  assert.deepEqual(requests[1][2].tags[0].delete, ['IFC.Class']);
  await assert.rejects(undoIfcTags(controller as never, 'a', { ...written, writtenAt: '2000-01-01T00:00:00Z' }));
  assert.equal(requests.length, 2);
});

test('Cloud list mapping uses immutable artifact parents and the server receipt undo deadline', async () => {
  const { publishedIfcEntry } = await import('../src/design-canvas/ifc-integration.js');
  const ref = { artifactId: 'suggestion', version: 1 }, parent = { artifactId: 'capture', version: 1 };
  const until = new Date(Date.now() + 600_000).toISOString();
  const previous = [{ objectId: column.objectId, values: { 'IFC.Class': null } }];
  const entry = publishedIfcEntry({ artifactRef: ref, areaId: 'area', at: '2020-01-01T00:00:00Z', state: 'written', author: 'agent', objects: [{ ...column, function: 'Edited support' }], receipt: { written: 1, previous } as never, undoUntil: until }, { parentRefs: [parent] } as never, { objects: [column] } as never);
  assert.equal(entry.suggestion.objects[0]!.function, 'Edited support');
  assert.deepEqual(entry.parentRefs, [parent]); assert.equal(entry.status, 'written'); assert.equal(entry.author, 'agent');
  assert.deepEqual(entry.previous, previous); assert.equal(Date.parse(entry.writtenAt!), Date.parse(until) - 600_000);
});

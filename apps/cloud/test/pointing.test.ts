// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { RunIntent, ViewCaptureRecord } from '@aimo/contracts';
import { frozenIntentPrompt } from '../src/design-workflows/intent-links.js';
import { viewRestoreCall } from '../src/canvas/document-action-adapters.js';
import { ifcConstraintTarget, inputRequirements } from '../src/anchor-seeding.js';

const record = JSON.parse(readFileSync(new URL('../../../packages/contracts/fixtures/view-capture/v2-rhino-full.json', import.meta.url), 'utf8')) as ViewCaptureRecord;
const intent: RunIntent = { clientRequestId: 'point', intent: 'These', boardId: 'board', expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [{ annotationId: 'mark', kind: 'text', artifactRef: { artifactId: 'image', version: 1 }, pageId: 'page-1', position: { x: 0.1, y: 0.2 }, text: 'Change these' }] };

test('pointing prompt preserves old annotation bytes and appends bounded objectRefs with v2 host units and IFC tags', () => {
  const legacy = 'These\n\nAnnotations:\n#1 [point 0.1,0.2] (image v1 page-1): "Change these"';
  assert.equal(frozenIntentPrompt(intent), legacy);
  const input = structuredClone(intent); input.annotations[0]!.objectRefs = record.selection.objects.map(({ id, name, layer }) => ({ id, name, layer }));
  assert.equal(frozenIntentPrompt(input), legacy + '; objects: ' + input.annotations[0]!.objectRefs.map(object => `${object.id} "${object.name}" (${object.layer})`).join(', '));
  input.annotations[0]!.objectRefs = Array.from({ length: 23 }, (_, i) => ({ id: String(i) }));
  assert.match(frozenIntentPrompt(input), / \+3$/);
  const prompt = frozenIntentPrompt(input, [record]); assert.match(prompt, /Rhino view capture \(Millimeters\)/); assert.match(prompt, /\[IfcColumn.COLUMN Load-bearing column\]/);
});

test('selection-only restore has no camera operation and works without an image', () => {
  const { imageRef: _image, ...noImage } = record;
  const call = viewRestoreCall(noImage, [record.selection.objects[0]!.id], true);
  assert.equal(call.steps.length, 1); assert.equal(call.steps[0]!.kind, 'operation');
  assert.deepEqual(call.steps[0], { kind: 'operation', name: 'select_objects', version: '1.1.0', parameters: { Ids: [record.selection.objects[0]!.id], Replace: true } });
});

test('explicit IFC class requirements draft a userStrings selector', () => {
  const target = { type: 'rhino.objects', query: { userStrings: { 'IFC.Class': 'IfcColumn' } } };
  assert.deepEqual(ifcConstraintTarget('所有 IfcColumn 都应保留'), target);
  assert.deepEqual(ifcConstraintTarget('All IfcColumn should remain'), target);
  assert.equal(ifcConstraintTarget('all IfcImaginary'), undefined);
  assert.deepEqual(inputRequirements([{ source: { kind: 'intent', runId: 'run' }, label: 'intent', text: '所有 IfcColumn 都应保留' }])[0]!.target, target);
});

import { captureContext, readViewCapture } from '../src/canvas/view-capture.js';
import { viewCaptureRead } from '../src/canvas/document-action-adapters.js';
import { captureFixture } from './capture-support.js';

test('v1 and v2 fixture readers retain metadata; web capture normalizes host screen boxes and preserves bbox', t => {
  const f = captureFixture(t);
  for (const name of ['v1-min', 'v2-rhino-full', 'v2-no-image']) {
    const bytes = readFileSync(new URL(`../../../packages/contracts/fixtures/view-capture/${name}.json`, import.meta.url), 'utf8');
    const ref = f.service.artifacts.createManaged(f.project.projectId, undefined, name + '.json', bytes, 'json', 'application/vnd.aimo.view-capture+json', [], f.actor.principalId);
    assert.deepEqual(readViewCapture(f.service.artifacts, f.actor, f.project.projectId, ref), JSON.parse(bytes));
  }
  const body = { Ok: true, Reports: [
    { Success: true, Payload: { ActiveViewKnown: true, ActiveViewportId: record.viewportId, Viewports: [{ Id: record.viewportId, Name: 'Perspective', Width: 1000, Height: 500, DisplayMode: 'Shaded', Projection: 'Perspective', CameraValid: true, CameraLocation: { X: 1, Y: 2, Z: 3 }, CameraTarget: { X: 0, Y: 0, Z: 0 }, CameraUp: { X: 0, Y: 0, Z: 1 } }] } },
    { Success: true, Payload: { Objects: [{ Id: record.selection.objects[0]!.id, ObjectType: 'Brep', Name: 'Column', Layer: 'Columns', BoundingBoxMin: { X: 0, Y: 0, Z: 0 }, BoundingBoxMax: { X: 600, Y: 600, Z: 4200 }, ScreenBox: { X: 100, Y: 100, Width: 100, Height: 300 } }], TotalCount: 1, Truncated: false } },
  ] };
  const context = captureContext(body, record.document); assert.equal(context.schemaVersion, 'aimo/view-capture/v2');
  assert.deepEqual(context.selection.objects[0]!.bbox, record.selection.objects[0]!.bbox);
  assert.deepEqual(context.selection.objects[0]!.screenBox, { x: 0.1, y: 0.2, w: 0.1, h: 0.6 });
  const modern = viewCaptureRead({ operations: [{ name: 'get_selected_objects_info', version: '1.2.0', targetKind: 'Rhino', scope: 'RhinoDocument' }] } as never);
  assert.equal((modern.steps[1] as { version: string }).version, '1.2.0');
  assert.equal((modern.steps[1] as { parameters: Record<string, unknown> }).parameters.IncludeScreenBoxes, true);
  assert.equal((viewCaptureRead().steps[1] as { version: string }).version, '1.1.0');
});

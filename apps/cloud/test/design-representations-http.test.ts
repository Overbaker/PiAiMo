// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Task 5.3: the production save -> load -> annotation restore loop for model-derived plan/section/sheet
// representations through the canonical HTTP routes, across a service restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertContract } from '@aimo/contracts';
import type { ArtifactRef, DesignRepresentationAnnotationList, DesignRepresentationAnnotationRecord, DesignRepresentationList, DesignRepresentationRecord } from '@aimo/contracts';
import { workflowFixture } from './support/workflow-fixture.js';

const plane = { system: 'view_2d', unit: 'm', dimension: 2, name: 'plan' };
const world = { system: 'world_3d', unit: 'mm', dimension: 3 };
function representation(source: ArtifactRef, options: { viewVersion?: number; far?: number; mapping?: Record<string, unknown> } = {}) {
  const transform = { fromFrame: plane, toFrame: world, matrix: [1, 0, 0, 100, 0, 1, 0, 200, 0, 0, 1, 7500, 0, 0, 0, 1], unitScale: 1000 };
  const view = { viewId: 'level-2', viewVersion: options.viewVersion ?? 1, viewType: 'plan', sourceModelRef: source, camera: { position: [0, 0, 50], target: [0, 0, 0], up: [0, 1, 0], fov: 45, near: 0.1, far: options.far ?? 1000 }, level: { levelName: 'L2', elevation: 7200, elevationUnit: 'mm', sourceModelRef: source }, transformToWorld: transform };
  return { representationId: 'plan-l2', kind: 'plan', sourceRef: { sourceModelRef: source }, coordinateFrame: plane, viewBinding: view, coordinateTransform: transform, elementMapping: options.mapping ?? { meaning: 'visual_reference', hasObjectMapping: false } };
}

test('5.3 a plan representation and its annotation survive save, restart and load, and restore to the exact source version and view', async t => {
  const f = await workflowFixture(t, { keepDirectory: true });
  t.after(() => import('node:fs').then(fs => fs.rmSync(f.directory, { recursive: true, force: true })));
  const model = await f.upload('site.glb', 'glb model bytes v1', 'json', 'model/gltf-binary');
  const call = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
    const response = await fetch(f.base + '/api/v1/projects/' + f.project.projectId + path, { method, headers: f.login(), ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  const saved = await call('POST', '/design-representations', { clientRequestId: 'save-1', representation: representation(model) });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const record = assertContract<DesignRepresentationRecord>('DesignRepresentationRecord', saved.body);
  assert.equal(record.version, 1);
  assert.deepEqual(record.sources, [{ artifactRef: model, availability: 'available' }]);
  assert.deepEqual(record.componentEdit, { visualReferenceOnly: true, canDirectEditComponents: false }, 'a plan without object mapping never claims component editing');
  assert.deepEqual((await call('POST', '/design-representations', { clientRequestId: 'save-1', representation: representation(model) })).body, saved.body, 'replay');
  assert.equal((await call('POST', '/design-representations', { clientRequestId: 'save-1', representation: representation(model, { far: 900 }) })).status, 409, 'a request identity names one content');
  // The same view identity cannot silently name another snapshot; a changed view needs a new viewVersion.
  const conflict = await call('POST', '/design-representations', { clientRequestId: 'save-2', representation: representation(model, { far: 900 }) });
  assert.equal(conflict.status, 409); assert.equal(conflict.body.code, 'representation_view_version_conflict');
  const v2 = await call('POST', '/design-representations', { clientRequestId: 'save-3', representation: representation(model, { far: 900, viewVersion: 2 }) });
  assert.equal(v2.body.version, 2, 'changed content is the next immutable version');
  const marked = await call('POST', '/design-representations/plan-l2/versions/1/annotations', { clientRequestId: 'mark', annotation: { annotationId: 'window-bay', targetViewId: 'level-2', targetViewVersion: 1, sourceModelRef: model, positionFrame: plane, position2D: [1, 2], note: '开窗' } });
  assert.equal(marked.status, 200, JSON.stringify(marked.body));
  const annotation = assertContract<DesignRepresentationAnnotationRecord>('DesignRepresentationAnnotationRecord', marked.body);
  assert.deepEqual(annotation.restored.restoredWorldPosition, [1100, 2200, 7500]);
  const wrongView = await call('POST', '/design-representations/plan-l2/versions/1/annotations', { clientRequestId: 'mark-wrong', annotation: { annotationId: 'other', targetViewId: 'level-2', targetViewVersion: 2, sourceModelRef: model, positionFrame: plane, position2D: [1, 2] } });
  assert.equal(wrongView.status, 409, 'an annotation targets the exact view version of the stored representation');
  const otherSource = await call('POST', '/design-representations/plan-l2/versions/1/annotations', { clientRequestId: 'mark-source', annotation: { annotationId: 'stale', targetViewId: 'level-2', targetViewVersion: 1, sourceModelRef: { ...model, version: model.version + 1 }, positionFrame: plane, position2D: [1, 2] } });
  assert.equal(otherSource.status, 400); assert.equal(otherSource.body.code, 'annotation_source_version_mismatch');
  // Restart: the stored representation and annotation restore the same exact context.
  await f.restart();
  const loaded = await call('GET', '/design-representations/plan-l2/versions/1');
  assert.equal(loaded.status, 200);
  assert.deepEqual(loaded.body.representation, saved.body.representation);
  const restored = await call('GET', '/design-representations/plan-l2/versions/1/annotations/window-bay');
  assert.equal(restored.status, 200);
  assert.deepEqual(restored.body.restored, annotation.restored);
  assert.deepEqual(restored.body.restored.level, { levelName: 'L2', elevation: 7200, elevationUnit: 'mm', sourceModelRef: model });
  assert.equal((await call('GET', '/design-representations/plan-l2/versions/9')).status, 404);
});

test('5.3 sources must be available exact versions of the project; a mapped representation is reported as such', async t => {
  const f = await workflowFixture(t);
  const model = await f.upload('site.glb', 'glb model bytes v1', 'json', 'model/gltf-binary');
  const headers = f.login();
  const save = (body: unknown) => fetch(f.base + '/api/v1/projects/' + f.project.projectId + '/design-representations', { method: 'POST', headers, body: JSON.stringify(body) });
  const missing = await save({ clientRequestId: 'missing', representation: representation({ artifactId: 'absent', version: 1 }) });
  assert.equal(missing.status, 409);
  const unmapped = await save({ clientRequestId: 'claims-edit', representation: representation(model, { mapping: { meaning: 'visual_reference', hasObjectMapping: false, claimsDirectComponentEdit: true } }) });
  assert.equal(unmapped.status, 400, 'direct editing cannot be claimed without an element mapping');
  const mapped = await save({ clientRequestId: 'mapped', representation: representation(model, { mapping: { meaning: 'bim_element_mapped', hasObjectMapping: true, claimsDirectComponentEdit: true, elementMap: { 'wall-1': 'rhino-object-1' } } }) });
  assert.equal(mapped.status, 200);
  assert.deepEqual((await mapped.json() as DesignRepresentationRecord).componentEdit, { visualReferenceOnly: false, canDirectEditComponents: true });
  const outsider = f.service.auth.login('outsider', 'round2-test-only');
  const forbidden = await fetch(f.base + '/api/v1/projects/' + f.project.projectId + '/design-representations/plan-l2/versions/1', { headers: { Cookie: 'aimo_session=' + outsider.sessionId, Origin: 'http://127.0.0.1:3000' } });
  assert.equal(forbidden.status, 403, 'another user cannot read the project representation');
});

test('5.3 the canvas lists the latest representation of an exact source version and the annotations stored on one version', async t => {
  const f = await workflowFixture(t);
  const model = await f.upload('site.glb', 'glb model bytes v1', 'json', 'model/gltf-binary');
  const other = await f.upload('other.glb', 'glb model bytes v2', 'json', 'model/gltf-binary');
  const call = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
    const response = await fetch(f.base + '/api/v1/projects/' + f.project.projectId + path, { method, headers: f.login(), ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  assert.deepEqual((await call('GET', '/design-representations')).body, { representations: [] });
  assert.equal((await call('POST', '/design-representations', { clientRequestId: 'a1', representation: representation(model) })).status, 200);
  assert.equal((await call('POST', '/design-representations', { clientRequestId: 'a2', representation: representation(model, { far: 900, viewVersion: 2 }) })).status, 200);
  assert.equal((await call('POST', '/design-representations', { clientRequestId: 'b1', representation: { ...representation(other), representationId: 'plan-other', viewBinding: { ...representation(other).viewBinding, viewId: 'other-view' } } })).status, 200);
  const bySource = await call('GET', `/design-representations?sourceArtifactId=${model.artifactId}&sourceVersion=${model.version}`);
  assert.equal(bySource.status, 200, JSON.stringify(bySource.body));
  const list = assertContract<DesignRepresentationList>('DesignRepresentationList', bySource.body);
  assert.deepEqual(list.representations.map(value => [value.representationId, value.version]), [['plan-l2', 2]], 'only the latest version, only of this exact source');
  assert.deepEqual((await call('GET', `/design-representations?sourceArtifactId=${model.artifactId}&sourceVersion=${model.version + 1}`)).body, { representations: [] });
  assert.equal((await call('GET', '/design-representations')).body.representations.length, 2);
  assert.equal((await call('GET', '/design-representations?sourceVersion=1')).status, 400, 'a version filter needs its artifact');
  const mark = (annotationId: string, position2D: number[]) => call('POST', '/design-representations/plan-l2/versions/1/annotations', { clientRequestId: annotationId, annotation: { annotationId, targetViewId: 'level-2', targetViewVersion: 1, sourceModelRef: model, positionFrame: plane, position2D } });
  assert.equal((await mark('first', [1, 2])).status, 200);
  assert.equal((await mark('second', [0, 0])).status, 200);
  const annotations = assertContract<DesignRepresentationAnnotationList>('DesignRepresentationAnnotationList', (await call('GET', '/design-representations/plan-l2/versions/1/annotations')).body);
  assert.deepEqual(annotations.annotations.map(value => [value.annotationId, value.restored.restoredWorldPosition]), [['first', [1100, 2200, 7500]], ['second', [100, 200, 7500]]]);
  assert.deepEqual((await call('GET', '/design-representations/plan-l2/versions/2/annotations')).body, { annotations: [] }, 'annotations belong to one exact version');
  assert.equal((await call('GET', '/design-representations/plan-l2/versions/9/annotations')).status, 404);
});

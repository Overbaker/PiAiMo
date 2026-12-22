// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { boxMesh, classifyTopology, encodeMesh, gridMesh, volumeIoU, type MeshData } from '../src/core/index.js';

const shell = () => gridMesh(6, 6, (u, v) => [u * 10, v * 8, 2 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v)]);
const ribbonA = () => gridMesh(8, 2, (u, v) => [u * 20, (v - 0.5) * 3, u * 10]);
const ribbonB = () => gridMesh(2, 8, (u, v) => [10 + (u - 0.5) * 3, (v - 0.5) * 20, 3 + v * 4]);

test('an open thin shell is diagnosed as intended and never sealed; volume IoU is not applicable', () => {
  const mesh = shell(), before = encodeMesh(mesh);
  const report = classifyTopology([{ id: 'roof', declared: 'open-shell', mesh }], []);
  assert.equal(report.errors, 0); assert.equal(report.parts.roof.closed, false);
  assert.ok(report.diagnostics.some(d => d.code === 'open_shell_preserved'));
  assert.deepEqual(encodeMesh(mesh), before, 'geometry untouched');
  const iou = volumeIoU({ id: 'a', declared: 'open-shell', mesh }, { id: 'b', declared: 'open-shell', mesh: shell() });
  assert.equal(iou.applicable, false);
});

test('declared intentional interpenetration is kept, the same crossing undeclared is an error', () => {
  const parts = [{ id: 'a', declared: 'open-shell' as const, mesh: ribbonA() }, { id: 'b', declared: 'open-shell' as const, mesh: ribbonB() }];
  const intended = classifyTopology(parts, [{ a: 'a', b: 'b', kind: 'intentional-interpenetration' }]);
  assert.equal(intended.errors, 0); assert.ok(intended.diagnostics.some(d => d.code === 'intentional_interpenetration'));
  const undeclared = classifyTopology(parts, []);
  assert.ok(undeclared.diagnostics.some(d => d.code === 'erroneous_interpenetration')); assert.equal(undeclared.errors, 1);
});

test('intended union of touching solids is not an error; a self-crossing part is', () => {
  const union = classifyTopology([{ id: 'podium', declared: 'closed-solid', mesh: boxMesh([0, 0, 0], [10, 10, 4]) }, { id: 'tower', declared: 'closed-solid', mesh: boxMesh([2, 2, 4], [6, 6, 20]) }], [{ a: 'podium', b: 'tower', kind: 'intended-union' }]);
  assert.equal(union.errors, 0); assert.equal(union.parts.podium.validClosedVolume, true);
  const a = ribbonA(), b = ribbonB(), offset = a.positions.length / 3;
  const crossing: MeshData = { positions: [...a.positions, ...b.positions], indices: [...a.indices, ...b.indices.map(i => i + offset)] };
  const self = classifyTopology([{ id: 'wrong', declared: 'open-shell', mesh: crossing }], []);
  assert.ok(self.diagnostics.some(d => d.code === 'erroneous_self_intersection'));
  const holed = boxMesh([0, 0, 0], [1, 1, 1]); holed.indices.splice(0, 3);
  assert.ok(classifyTopology([{ id: 'box', declared: 'closed-solid', mesh: holed }], []).diagnostics.some(d => d.code === 'closed_solid_has_holes'));
  assert.equal(volumeIoU({ id: 'a', declared: 'closed-solid', mesh: holed }, { id: 'b', declared: 'closed-solid', mesh: boxMesh([0, 0, 0], [1, 1, 1]) }).applicable, false);
});

test('volume IoU is computed only for valid closed solids', () => {
  const same = volumeIoU({ id: 'a', declared: 'closed-solid', mesh: boxMesh([0, 0, 0], [2, 2, 2]) }, { id: 'b', declared: 'closed-solid', mesh: boxMesh([0, 0, 0], [2, 2, 2]) });
  assert.ok(same.applicable && Math.abs(same.value - 1) < 1e-9);
  const shifted = volumeIoU({ id: 'a', declared: 'closed-solid', mesh: boxMesh([0, 0, 0], [2, 2, 2]) }, { id: 'b', declared: 'closed-solid', mesh: boxMesh([1, 0, 0], [3, 2, 2]) }, 24);
  assert.ok(shifted.applicable && Math.abs(shifted.value - 1 / 3) < 0.05, JSON.stringify(shifted));
});

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertContract } from '../src/index.js';

test('working-set artifact references are immutable, reference-only and cannot also supply a target', () => {
  const entry = { entryId: 'reference.one', artifactRef: { artifactId: 'image.one', version: 1 }, label: '参考', role: 'reference', provenance: 'user' };
  assertContract('WorkingSetEntry', entry);
  assert.throws(() => assertContract('WorkingSetEntry', { ...entry, role: 'edit' }));
  assert.throws(() => assertContract('WorkingSetEntry', { ...entry, artifactRef: { artifactId: 'image.one' } }));
  assert.throws(() => assertContract('WorkingSetEntry', { ...entry, target: { kind: 'router_local', deviceId: 'device.one' } }));
  assert.throws(() => assertContract('WorkingSetEntry', { ...entry, role: 'owner' }));
});

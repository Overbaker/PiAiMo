// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { NativeCreateJournal } from '../src/design-canvas/native-create-journal.js';

const request = { clientRequestId: 'first', title: 'Facade', executionId: 'capture', snapshotRef: { artifactId: 'snapshot', version: 1 } };
function disk() { const values = new Map<string, string>(); return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } }; }

test('native creation keeps its request, title and original area across reload', () => {
  const storage = disk(), first = new NativeCreateJournal('owner.project', storage);
  first.begin(request, 'original');
  const restored = new NativeCreateJournal('owner.project', storage);
  assert.deepEqual(restored.begin({ ...request, clientRequestId: 'fresh-ui' }, 'other'), { areaId: 'original', request });
  assert.throws(() => restored.begin({ ...request, title: 'Changed' }, 'other'), /核查原请求/);
  assert.equal(new NativeCreateJournal('other.project', storage).list().length, 0);
  restored.complete('first'); assert.equal(first.list().length, 0);
});

test('failed persistence or corrupt records cannot silently replace a pending creation', () => {
  const storage = disk(), journal = new NativeCreateJournal('key', storage);
  journal.begin(request, 'original');
  storage.setItem = () => { throw Error('storage denied'); };
  assert.throws(() => journal.complete('first'), /storage denied/); assert.equal(journal.list().length, 1);
  assert.throws(() => journal.begin({ ...request, executionId: 'other', snapshotRef: { artifactId: 'other', version: 1 } }), /storage denied/);
  assert.equal(journal.list().length, 1);
  assert.throws(() => new NativeCreateJournal('bad', { getItem: () => '{}', setItem: () => {} }).begin(request), /恢复记录/);
});

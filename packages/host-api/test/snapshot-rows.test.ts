// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { conversationSnapshotPage, conversationSnapshotRows, type SnapshotRowsInput } from '../src/index.js';

test('shared snapshot rows are deterministic, independent of scope, carry no role or generation and do not modify input', () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 80 }), fc.string({ maxLength: 40 }), (count, name) => {
    const input: SnapshotRowsInput = {
      snapshot: { snapshotId: 'snapshot', contentHash: 'hash', schemaVersion: 1, completeness: 'partial', catalogs: [
        { profileKey: 'b', catalogHash: 'hash-b' }, { profileKey: 'a', catalogHash: 'hash-a' },
      ] },
      targets: Array.from({ length: count }, (_, index) => ({ targetRef: `ref-${index}`, incarnation: `inc-${index}`,
        deviceId: `device-${index % 3}`, host: 'Rhino', documentId: `doc-${index}`, displayName: name,
        generation: index === 0 ? null : index, profileKey: 'a' })),
      createdTargets: { targets: [] }, scope: { revision: 1, entries: [{ targetRef: `ref-${count - 1}`, role: 'output' }] },
      operationIndex: [], offlineDeviceIds: ['offline-b', 'offline-a'], pagePaths: ['/aimo/host/snapshot/inventory.json'],
    };
    const before = structuredClone(input);
    const result = conversationSnapshotRows(input);
    const reversed = structuredClone(input);
    reversed.targets = [...reversed.targets].reverse();
    reversed.snapshot.catalogs.reverse();
    reversed.offlineDeviceIds = [...reversed.offlineDeviceIds].reverse();
    assert.deepEqual(conversationSnapshotRows(reversed), result);
    assert.deepEqual(input, before);
    assert.equal(result.targetCount, count);
    const rows = result.rows.map(row => JSON.parse(row));
    // Rows do not depend on scope (roles live in the aimo.scope section), and writes need no generation.
    assert.deepEqual(conversationSnapshotRows({ ...input, scope: { revision: 2, entries: [{ targetRef: 'ref-0', role: 'editable' }] } }), result);
    assert.ok(rows.every(row => !('role' in row) && !('generation' in row)));
    assert.ok(rows.some(row => row.page === '/aimo/host/current/inventory.json'));
    assert.equal(rows.find(row => row.targetRef === 'ref-0').availability, 'online');
    assert.equal(rows.find(row => row.deviceId === 'offline-a').availability, 'offline');
    assert.equal(rows.filter(row => row.targetRef).length, count);
    assert.deepEqual(conversationSnapshotPage(input), {
      path: '/aimo/conversation/aimo.host_snapshot.jsonl', content: result.rows.join('\n') + '\n',
    });
  }), { seed: 23043, numRuns: 100 });
});

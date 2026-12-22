// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { conversationSnapshotPage, CREATED_TARGETS_PATH, SNAPSHOT_ROWS_PATH } from '@aimo/host-api';
import { buildSnapshot } from '../src/host/snapshot.js';
import { context, discovery, fixture, value } from './snapshot-fixture.js';

test('L0 snapshot overflow uses shared rows, current scope, catalog indexes, offline availability and created-target page', async () => {
  const input = discovery(2);
  input.devices.push({ ...input.devices[0]!, deviceId: 'offline', connectionState: 'offline' });
  const f = fixture(input);
  try {
    const snapshot = value(await f.service.build(context));
    const before = JSON.stringify(snapshot);
    const targetRef = snapshot.targets.at(-1)!.targetRef;
    f.scope.entries.push({ targetRef, role: 'output' });
    const created = buildSnapshot(discovery(3), 0).targets.find(target => target.documentId === 'document-2')!;
    const receipt = { receiptId: 'receipt', outcome: 'succeeded' as const, generation: 1,
      createdTargets: [{ ...created, generation: 1 }], artifacts: [], report: {} };
    f.receipts.set('execution', receipt);
    value(await f.service.mergeCreatedTargets(context, 'execution', receipt));
    const data = value(await f.service.contextData(context));
    const page = data.pages.find(page => page.path === SNAPSHOT_ROWS_PATH)!;
    assert.deepEqual(page, conversationSnapshotPage({ snapshot: snapshot.document, targets: snapshot.targets,
      createdTargets: data.createdTargets, scope: f.scope, operationIndex: snapshot.operationIndex,
      offlineDeviceIds: snapshot.offlineDeviceIds, pagePaths: snapshot.pages.map(page => page.path) }));
    const rows = page.content.trim().split('\n').map(row => JSON.parse(row));
    // Rows are scope-independent: roles render in the aimo.scope section, so a scope decision leaves them unchanged.
    assert.ok(rows.some(row => row.targetRef === targetRef));
    assert.ok(rows.every(row => !('role' in row)));
    assert.deepEqual(rows.filter(row => row.name), snapshot.operationIndex);
    assert.deepEqual(rows.filter(row => row.catalogHash), snapshot.document.catalogs);
    assert.ok(rows.some(row => row.deviceId === 'offline' && row.availability === 'offline'));
    assert.ok(rows.some(row => row.page === CREATED_TARGETS_PATH));
    for (const row of rows.filter(row => row.page)) assert.ok(data.pages.some(page => page.path === row.page));
    f.scope.entries[0]!.role = 'reference';
    const next = value(await f.service.contextData(context)).pages.find(page => page.path === SNAPSHOT_ROWS_PATH)!;
    assert.deepEqual(next, page);
    assert.equal(JSON.stringify(value(await f.service.read(context))), before);
    assert.equal(f.calls, 1);
  } finally { f.close(); }
});

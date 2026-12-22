// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { buildSnapshot } from '../src/host/snapshot.js';
import { snapshotConversationKey } from '../src/host/snapshot-service.js';
import { context, discovery, fixture, value } from './snapshot-fixture.js';

test('P21: no first request precedes an atomic snapshot commit across build crashes and restart', async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom('discovery', 'host_snapshot_blob', 'aimo.snapshot', 'committed', 'request', 'none'), async boundary => {
    const f = fixture();
    let requests = 0;
    try {
      f.crashAt(boundary);
      const request = async () => {
        assert.ok(f.store.get('aimo.snapshot', snapshotConversationKey(context)));
        assert.equal(f.store.all('host_snapshot_blob').length, 1);
        if (boundary === 'request') throw new Error('crash before first request');
        requests++;
      };
      if (boundary === 'request') await assert.rejects(f.service.withSnapshot(context, request), /crash/);
      else await f.service.withSnapshot(context, request);
      if (['discovery', 'host_snapshot_blob', 'aimo.snapshot'].includes(boundary)) {
        assert.equal(requests, 0);
        assert.equal(f.store.all('host_snapshot_blob').length, 0);
      }
      f.reopen();
      value(await f.service.withSnapshot(context, async snapshot => {
        assert.deepEqual(f.store.get('aimo.snapshot', snapshotConversationKey(context)), snapshot.document);
        requests++;
      }));
      assert.equal(requests, boundary === 'none' ? 2 : 1);
      assert.equal(f.calls, ['discovery', 'host_snapshot_blob', 'aimo.snapshot'].includes(boundary) ? 2 : 1);
    } finally { f.close(); }
  }), { seed: 21007, numRuns: 60 });
});

test('partial devices, full inventory/catalog pages, relationships and fingerprints survive preload', () => {
  const input = discovery();
  input.devices.push({ ...input.devices[0]!, deviceId: 'offline', connectionState: 'offline' });
  input.observations[0]!.targets.completeness = 'partial';
  input.observations[0]!.targets.relationships = [{ hostInstanceId: 'host', rhinoDocumentId: 'document-0', ghDocumentId: 'gh', source: 'creation', observedAt: 'now' }];
  const snapshot = buildSnapshot(input, 7, 'snapshot');
  assert.equal(snapshot.document.completeness, 'partial');
  assert.deepEqual(snapshot.offlineDeviceIds, ['offline']);
  const inventory = JSON.parse(snapshot.pages[0]!.content);
  assert.equal(inventory.devices[1].completeness, 'partial');
  assert.equal(inventory.inventories[0].relationships[0].ghDocumentId, 'gh');
  assert.equal(inventory.inventories[0].targets[0].targetRef, snapshot.targets[0]!.targetRef);
  assert.equal(inventory.catalogs[0].operations[0].description, 'Save');
  assert.equal(inventory.hosts[0].softwareFingerprint, 'Rhino8/plugin1');
  assert.equal(JSON.parse(snapshot.pages[1]!.content).catalog.operations[0].parameterSchema.type, 'object');
  assert.equal(JSON.parse(snapshot.pages.at(-1)!.content).catalogs[0].path, snapshot.pages[1]!.path);
  assert.ok(snapshot.blob.includes('Rhino8/plugin1'));
  assert.equal(snapshot.observedScopeRevision, 7);
  // Pages live under the stable current-snapshot mount, whatever the snapshot identifier.
  assert.ok(snapshot.pages.every(page => page.path.startsWith('/aimo/host/current/')));
});

test('an offline host with no catalog does not prevent admission', () => {
  const input = discovery();
  input.devices[0]!.connectionState = 'offline';
  input.observations = [];
  const snapshot = buildSnapshot(input, 0);
  assert.equal(snapshot.document.completeness, 'partial');
  assert.deepEqual(snapshot.targets, []);
  assert.deepEqual(snapshot.document.catalogs, []);
  assert.equal(JSON.parse(snapshot.pages[0]!.content).hosts.length, 1);
});

test('absent generation stays unknown in the committed snapshot and inventory', () => {
  const input = discovery();
  const address = input.observations[0]!.targets.targets[0]!.target;
  if (address.kind === 'host_selector') delete address.targetGeneration;
  const snapshot = buildSnapshot(input, 0);
  const targetRef = snapshot.targets[0]!.targetRef;
  assert.equal(snapshot.targets[0]!.generation, null);
  assert.deepEqual(JSON.parse(snapshot.pages[0]!.content).unknownGenerationRefs, [targetRef]);
});

test('deterministic snapshot bytes exclude scope roles/revision and retain every target in inventory', () => {
  const input = discovery(250);
  input.observations[0]!.targets.targets.forEach(item => { item.displayName += '树'.repeat(60); });
  const a = buildSnapshot(input, 1, 'snapshot');
  const reordered = structuredClone(input);
  reordered.observations[0]!.targets.targets.reverse();
  const b = buildSnapshot(reordered, 99, 'snapshot');
  assert.equal(a.blob, b.blob);
  assert.equal(a.document.contentHash, b.document.contentHash);
  assert.equal(JSON.parse(a.pages[0]!.content).targets.length, 250);
  assert.equal(snapshotRoles(a.blob), false);
});

function snapshotRoles(blob: string): boolean { return /"role"|"revision"/.test(blob); }

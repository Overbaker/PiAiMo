// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalJson } from '@aimo/contracts';
import { catalogHash, capabilityProfileKey } from '../../src/host/catalog.js';
import { snapshotConversationKey } from '../../src/host/snapshot-service.js';
import { context, discovery, fixture, value } from '../snapshot-fixture.js';

for (const version of [undefined, 1, 99]) test(`committed hash schema ${version ?? 'legacy'} is interpreted without replacing snapshot bytes`, async () => {
  const input = discovery(), f = fixture(input);
  try {
    const snapshot = value(await f.service.build(context));
    const entry = snapshot.document.catalogs[0]!;
    if (version === undefined) delete entry.hashSchemaVersion; else entry.hashSchemaVersion = version;
    entry.catalogHash = catalogHash(input.observations[0]!.capabilities, 1);
    const key = snapshotConversationKey(context);
    f.store.put('host_snapshot_blob', canonicalJson([key, snapshot.document.snapshotId]), snapshot);
    f.store.put('aimo.snapshot', key, snapshot.document);
    f.scope.entries.push({ targetRef: snapshot.targets[0]!.targetRef, role: 'editable' });
    f.dependencies.installed = async (_context, target) => ({ incarnation: target.incarnation, available: true,
      profileKey: capabilityProfileKey(input.profiles[0]!.profile), catalogHash: catalogHash(input.observations[0]!.capabilities),
      catalogHashes: { 1: catalogHash(input.observations[0]!.capabilities, 1), 2: catalogHash(input.observations[0]!.capabilities) } });
    f.reopen(); const before = canonicalJson(value(await f.service.read(context)));
    const checked = await f.service.checkTarget(context, snapshot.targets[0]!.targetRef, true);
    if (version === 99) { assert.equal(checked.ok, false); if (!checked.ok) assert.equal(checked.error.code, 'catalog_reload_required'); }
    else assert.equal(checked.ok, true);
    assert.equal(canonicalJson(value(await f.service.build(context))), before); assert.equal(f.calls, 1);
  } finally { f.close(); }
});

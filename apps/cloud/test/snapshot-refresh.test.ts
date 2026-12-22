// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { context, fixture, value } from './snapshot-fixture.js';
import { handleSnapshotRefreshHttp, handleSnapshotReloadCommand } from '../src/host/snapshot-refresh.js';
import { ConversationSnapshotService } from '../src/host/snapshot-service.js';

for (const action of ['build', 'refresh'] as const) test(`${action} revocation during discovery prevents both snapshot blob and pointer commits`, async () => {
  const f = fixture();
  try {
    if (action === 'refresh') value(await f.service.build(context));
    let entered!: () => void, resume!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { resume = resolve; });
    f.dependencies.discover = async () => { entered(); await gate; return structuredClone(f.input); };
    const before = f.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all();
    const pending = action === 'build' ? f.service.build(context) : f.service.refresh(context, { reason: 'Revocation race' });
    await started;
    f.revoke(); resume();
    const result = await pending;
    assert.ok(!result.ok); assert.equal(result.error.code, 'unauthorized');
    assert.deepEqual(f.store.db.prepare('SELECT * FROM records ORDER BY bucket,id').all(), before);
  } finally { f.close(); }
});

test('P23: random non-refresh events preserve immutable bytes and issue zero further discovery calls', async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom('compaction', 'restart', 'reconnect', 'host-change', 'provider-retry', 'tool-error', 'target-switch', 'elapsed-time'), { maxLength: 40 }), async events => {
    const f = fixture();
    try {
      const original = value(await f.service.build(context));
      const target = original.targets[0]!;
      f.scope.entries.push({ targetRef: target.targetRef, role: 'editable' });
      for (const event of events) {
        if (event === 'restart') f.reopen();
        if (event === 'reconnect' || event === 'host-change') {
          const item = f.input.observations[0]!.targets.targets[0]!.target;
          if (item.kind === 'host_selector') item.hostInstanceId += '-new';
          f.installed.set(target.targetRef, { incarnation: 'replaced', available: true, generation: 3, profileKey: target.profileKey, catalogHash: original.document.catalogs[0]!.catalogHash });
        }
        if (event === 'tool-error') assert.equal((await f.service.checkTarget(context, 'nonexistent', true)).ok, false);
        if (event === 'target-switch') await f.service.checkTarget(context, target.targetRef, true);
        if (event === 'provider-retry') value(await f.service.build(context));
        const current = value(await f.service.read(context));
        assert.deepEqual(current, original, event);
        value(await f.service.contextData(context));
        assert.deepEqual(value(await f.service.pages(context, original.document.snapshotId)), original.pages);
        assert.equal(f.calls, 1, event);
      }
      original.targets[0]!.displayName = 'mutated caller value';
      assert.notEqual(value(await f.service.read(context)).targets[0]!.displayName, original.targets[0]!.displayName);
    } finally { f.close(); }
  }), { seed: 23007, numRuns: 80 });
});

test('concurrent admission builds once; refresh requests serialize and commit in request order across failures', async () => {
  const f = fixture();
  try {
    const built = await Promise.all([f.service.build(context), f.service.build(context)]);
    assert.equal(value(built[0]!).document.snapshotId, value(built[1]!).document.snapshotId);
    assert.equal(f.calls, 1);
    const original = value(built[0]!);
    const started: number[] = [];
    const gates: (() => void)[] = [];
    let active = 0;
    f.dependencies.discover = async () => {
      const ordinal = started.length;
      started.push(ordinal);
      active++;
      assert.equal(active, 1);
      await new Promise<void>(resolve => { gates.push(resolve); });
      active--;
      if (ordinal === 1) throw new Error('device failure');
      const input = structuredClone(f.input);
      input.observations[0]!.targets.targets[0]!.displayName = `refresh-${ordinal}`;
      return input;
    };
    const first = handleSnapshotReloadCommand(f.service, context, '/reload');
    const secondService = new ConversationSnapshotService(f.records, f.dependencies);
    const second = handleSnapshotRefreshHttp(secondService, context, { reason: 'web refresh' });
    const third = f.service.refresh(context, { reason: 'aimo_reload_host' });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(started, [0]);
    assert.equal(value(await f.service.read(context)).document.snapshotId, original.document.snapshotId);
    gates[0]!();
    const command = await first;
    assert.ok(command.handled);
    const firstResult = value(command.result);
    const committed = JSON.stringify(value(await f.service.read(context)));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(started, [0, 1]);
    gates[1]!();
    const response = await second;
    assert.equal(response.statusCode, 503);
    const failed = response.body;
    assert.equal(failed.ok, false);
    if (!failed.ok) assert.equal(failed.error.code, 'refresh_failed');
    assert.equal(value(await f.service.read(context)).document.snapshotId, firstResult.snapshotId);
    assert.equal(JSON.stringify(value(await f.service.read(context))), committed);
    await new Promise(resolve => setImmediate(resolve));
    gates[2]!();
    const final = value(await third);
    assert.deepEqual(started, [0, 1, 2]);
    assert.equal(value(await f.service.read(context)).targets[0]!.displayName, 'refresh-2');
    assert.equal(value(await f.service.read(context)).document.snapshotId, final.snapshotId);
    assert.equal(f.store.all('host_snapshot_blob').length, 3);
    assert.deepEqual(value(await f.service.pages(context, original.document.snapshotId)), original.pages);
  } finally { f.close(); }
});

test('Durable reload command consumes only /reload; the HTTP action validates input and authorizes refresh', async () => {
  const f = fixture();
  try {
    const original = value(await f.service.build(context));
    for (const content of ['hello', '/reload_host', 'please /reload', '/reload\nthen execute']) {
      assert.deepEqual(await handleSnapshotReloadCommand(f.service, context, content), { handled: false });
    }
    for (const body of [undefined, {}, { reason: 1 }, { reason: 'refresh', targetRef: 'forged' }]) {
      assert.equal((await handleSnapshotRefreshHttp(f.service, context, body)).statusCode, 400);
    }
    assert.equal(f.calls, 1);
    const refreshed = await handleSnapshotRefreshHttp(f.service, context, { reason: 'Refresh host' });
    assert.equal(refreshed.statusCode, 200);
    assert.notEqual(value(refreshed.body).snapshotId, original.document.snapshotId);
    f.revoke();
    const before = JSON.stringify(f.store.all('host_snapshot_blob'));
    assert.equal((await handleSnapshotRefreshHttp(f.service, context, { reason: 'revoked' })).statusCode, 403);
    const denied = await handleSnapshotReloadCommand(f.service, context, '/reload retry');
    assert.ok(denied.handled && !denied.result.ok && denied.result.error.code === 'unauthorized');
    assert.equal(JSON.stringify(f.store.all('host_snapshot_blob')), before);
    assert.equal(f.calls, 2);
  } finally { f.close(); }
});

test('failed refresh transaction preserves the previous document and pages across restart', async () => {
  for (const boundary of ['discovery', 'host_snapshot_blob', 'aimo.snapshot']) {
    const f = fixture();
    try {
      const original = value(await f.service.build(context));
      f.crashAt(boundary);
      assert.equal((await f.service.refresh(context, { reason: 'refresh' })).ok, false);
      f.reopen();
      assert.deepEqual(value(await f.service.read(context)), original);
      assert.equal(f.store.all('host_snapshot_blob').length, 1);
    } finally { f.close(); }
  }
});

test('an exception after the refresh commit reports the committed snapshot as success', async () => {
  const f = fixture();
  try {
    const original = value(await f.service.build(context));
    f.input.observations[0]!.targets.targets[0]!.displayName = 'Committed refresh';
    f.crashAt('committed');
    const refreshed = value(await f.service.refresh(context, { reason: 'explicit refresh' }));
    assert.notEqual(refreshed.snapshotId, original.document.snapshotId);
    assert.equal(value(await f.service.read(context)).document.snapshotId, refreshed.snapshotId);
    f.reopen();
    assert.equal(value(await f.service.read(context)).targets[0]!.displayName, 'Committed refresh');
    assert.equal(value(await f.service.read(context)).document.contentHash, refreshed.contentHash);
    assert.deepEqual(value(await f.service.pages(context, original.document.snapshotId)), original.pages);
    assert.equal(f.calls, 2);
  } finally { f.close(); }
});

test('refresh replacement reports added/removed/replaced refs, new ID even when content is unchanged', async () => {
  const f = fixture();
  try {
    const original = value(await f.service.build(context));
    const same = value(await f.service.refresh(context, { reason: 'explicit' }));
    assert.equal(same.contentHash, original.document.contentHash);
    assert.notEqual(same.snapshotId, original.document.snapshotId);
    const target = f.input.observations[0]!.targets.targets[0]!.target;
    const metadata = target.kind === 'host_handle' ? target.metadata : target;
    f.input.observations[0]!.targets.targets[0]!.target = { kind: 'host_handle', deviceId: 'device', opaqueHandle: 'reopened', metadata: metadata as Exclude<typeof metadata, { kind: 'router_local' }> };
    const changed = value(await f.service.refresh(context, { reason: 'explicit' }));
    assert.deepEqual(changed.changes.removed, [original.targets[0]!.targetRef]);
    assert.equal(changed.changes.added.length, 1);
    assert.deepEqual(changed.changes.replaced, changed.changes.added);
    assert.notEqual(changed.contentHash, original.document.contentHash);
  } finally { f.close(); }
});

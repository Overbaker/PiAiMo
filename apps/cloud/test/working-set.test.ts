// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TargetAddress, WorkingSetEntry, CapabilityCatalog } from '@aimo/contracts';
import { WorkingSets, requireWorkingTarget } from '../src/working-set.js';
import { Store, CloudError, id, now } from '../src/store.js';

const target: TargetAddress = { kind: 'host_selector', deviceId: 'device.one', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '22222222-2222-4222-8222-222222222222' };
const entry: WorkingSetEntry = { entryId: 'entry.one', target, role: 'read', label: '场地', provenance: 'user' };
const denied = (code: string) => (e: unknown) => e instanceof CloudError && e.error.code === code;

test('legacy migration is narrow and retained after reopening; proposals are atomic and revision checked', () => {
  const path = mkdtempSync(join(tmpdir(), 'aimo-working-set-')); let store = new Store(path, true);
  const validate = (e: WorkingSetEntry) => { if (e.target?.deviceId !== 'device.one') throw new Error('unauthorized'); };
  try {
    let sets = new WorkingSets(store, 'conversation.one', validate, target);
    const legacy = sets.read(); assert.equal(legacy.entries.length, 1); assert.deepEqual(legacy.entries[0]!.target, target);
    const proposal = sets.propose({ expectedRevision: 0, entries: [entry], routingMode: 'fixed', reason: '只读场地' }, 'owner', 'model');
    assert.deepEqual(sets.read(), legacy);
    assert.throws(() => sets.decide({ proposalId: proposal.proposalId, expectedRevision: 0, accept: true }, 'other'), denied('working_set_forbidden'));
    sets.decide({ proposalId: proposal.proposalId, expectedRevision: 0, accept: true }, 'owner');
    assert.equal(sets.read().entries[0]!.role, 'read');
    assert.throws(() => sets.update({ expectedRevision: 0, entries: [], routingMode: 'auto' }), denied('working_set_stale'));
    const rejected = sets.propose({ expectedRevision: 1, entries: [], routingMode: 'auto', reason: 'remove' }, 'owner', 'model');
    sets.decide({ proposalId: rejected.proposalId, expectedRevision: 1, accept: false }, 'owner');
    assert.equal(sets.read().revision, 1);
    const stale = sets.propose({ expectedRevision: 1, entries: [], routingMode: 'auto', reason: 'old' }, 'owner', 'model');
    sets.update({ expectedRevision: 1, entries: [entry], routingMode: 'fixed' });
    assert.throws(() => sets.decide({ proposalId: stale.proposalId, expectedRevision: 1, accept: true }, 'owner'), denied('working_set_stale'));
    assert.throws(() => sets.update({ expectedRevision: 2, entries: [{ ...entry, target: { ...target, deviceId: 'other' } }], routingMode: 'auto' }), /unauthorized/);
    const expected = sets.read(); store.close(); store = new Store(path); sets = new WorkingSets(store, 'conversation.one', validate);
    assert.deepEqual(sets.read(), expected); assert.equal(store.all('working_set_history').length, 3);
  } finally { store.close(); rmSync(path, { recursive: true, force: true }); }
});

test('read-only entries reject code and unknown effects, while exact read-only operations are accepted', () => {
  const set = { conversationId: 'conversation.one', revision: 0, routingMode: 'auto' as const, entries: [entry], updatedAt: new Date().toISOString() };
  const call = { kind: 'operation' as const, name: 'summary', version: '1', parameters: {} };
  const catalog = { operations: [{ name: 'summary', version: '1', source: 'host', scope: 'RhinoDocument', targetKind: 'Rhino', mutability: 'read_only' }] } as CapabilityCatalog;
  requireWorkingTarget(set, target, call, catalog);
  assert.throws(() => requireWorkingTarget(set, target, call, { ...catalog, operations: [{ ...catalog.operations[0]!, mutability: 'unknown' }] }), denied('working_set_read_only'));
  assert.throws(() => requireWorkingTarget(set, target, { kind: 'code', lane: 'CSharpCode', codeArtifactRef: { artifactId: 'code', version: 1 } }, catalog), denied('working_set_read_only'));
  assert.throws(() => requireWorkingTarget({ ...set, entries: [] }, target, call, catalog), denied('working_set_target_required'));
  assert.throws(() => requireWorkingTarget(set, { ...target, documentId: '33333333-3333-4333-8333-333333333333' }, call, catalog), denied('working_set_target_required'));
});


test('PBT E7 provenance follows resource changes, never carried-over row IDs or provenance assertions', t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-provenance-pbt-'));
  const store = new Store(directory, true); t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  let seed = 8471;
  const random = (n: number) => (seed = seed * 16807 % 2147483647) % n;
  const modes = ['auto', 'rhino_geometry', 'gh_parametric'] as const;
  for (let trial = 0; trial < 360; trial++) {
    const conversationId = id(), currentMode = modes[random(3)]!;
    const current: WorkingSetEntry[] = Array.from({ length: 1 + random(6) }, (_, index) => {
      const provenance = (['implicit', 'explicit', undefined, 'user', 'legacy', 'host'] as const)[random(6)];
      return { entryId: id(), label: 'Resource ' + index, ...(provenance ? { provenance } : {}),
        ...(random(2) ? { target: { ...target, documentId: id() }, role: (['read', 'edit', 'output'] as const)[random(3)]! }
          : { artifactRef: { artifactId: id(), version: 1 }, role: 'reference' as const }) };
    });
    const rows: Array<{ previous?: WorkingSetEntry; next: WorkingSetEntry; contentChanged: boolean }> = current.filter(() => random(4) !== 0).map(previous => {
      const contentChanged = random(3) === 0;
      const next = { ...structuredClone(previous), entryId: random(2) ? previous.entryId : id(),
        provenance: (['implicit', 'explicit'] as const)[random(2)]!, ...(contentChanged ? { label: previous.label + ' changed' } : {}) };
      return { previous, next, contentChanged };
    });
    if (!rows.length || random(2)) rows.push({ previous: undefined,
      next: { entryId: id(), target: { ...target, documentId: id() }, role: 'edit', label: 'New resource', provenance: 'implicit' }, contentChanged: true });
    const deliveryMode = random(4) === 0 ? undefined : modes[random(3)]!;
    const insertion = random(2) ? 'explicit' : 'implicit';
    const path = random(3);
    store.put('working_set', conversationId, { conversationId, revision: 0, routingMode: 'auto', deliveryMode: currentMode, entries: current, updatedAt: now() });
    const sets = new WorkingSets(store, conversationId, () => {});
    const change = { expectedRevision: 0, routingMode: random(2) ? 'auto' as const : 'fixed' as const,
      entries: rows.map(row => row.next), ...(deliveryMode ? { deliveryMode } : {}) };
    const original = structuredClone(change);
    let result;
    if (path === 0) result = sets.update(change, insertion);
    else {
      const proposal = sets.propose({ ...change, reason: 'Randomized accepted scope' }, 'owner', path === 1 ? 'user' : 'model');
      result = sets.decide({ proposalId: proposal.proposalId, expectedRevision: 0, accept: true }, 'owner');
    }
    assert.deepEqual(change, original, 'caller input is immutable');
    for (const [index, row] of rows.entries()) {
      const deliveryChanged = deliveryMode !== undefined && deliveryMode !== currentMode && ['edit', 'output'].includes(row.next.role);
      const expected = !row.previous ? path === 0 ? insertion : 'explicit'
        : row.contentChanged || deliveryChanged ? 'explicit' : row.previous.provenance ?? 'explicit';
      assert.equal(result.entries[index]!.provenance, expected, 'trial ' + trial + ', resource ' + index);
    }
  }
});

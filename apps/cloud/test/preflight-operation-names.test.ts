// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { compactDiscovery, preflightContent, PREFLIGHT_MAX_CHARS } from '../src/pi.js';

/** Park–Miller, as in worker-property-fixture.ts. */
function random(seed: number) {
  let state = seed % 2147483647 || 1;
  const next = () => (state = state * 16807 % 2147483647) / 2147483647;
  for (let index = 0; index < 4; index++) next();
  return { int: (n: number) => Math.floor(next() * n), pick: <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!, chance: (p: number) => next() < p };
}
type Rng = ReturnType<typeof random>;
const LABELS = ['Cluster 重构.gh', '総合計画図 — 第二案', 'Ünïcödé façade 🏗️ study', 'plain.3dm'];
const MARKER = /^\+(\d+) more: call aimo_discover$/;

function rawDiscovery(rng: Rng) {
  const devices = Array.from({ length: 1 + rng.int(4) }, (_, index) => 'device-' + index + '-' + 'x'.repeat(rng.int(40)));
  const size = rng.pick([0, 3, 30, 120, 600, 2000]);
  return {
    devices: devices.map(deviceId => ({ deviceId, displayName: rng.pick(LABELS).repeat(1 + rng.int(3)), connectionState: 'online' })),
    targetReferences: Array.from({ length: rng.int(6) }, (_, index) => ({ targetRef: 'ref-' + index, displayName: rng.pick(LABELS), target: { kind: 'host_selector', targetKind: 'Grasshopper', scope: 'GhDocument', documentId: 'doc-' + index } })),
    observations: devices.map(deviceId => ({
      targets: { deviceId, observedAt: '2026-09-30T06:00:00.000Z', targets: Array.from({ length: rng.int(4) }, () => ({ displayName: rng.pick(LABELS), availability: 'Ready', target: { kind: 'host_selector', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: 'd' } })) },
      capabilities: { deviceId, completeness: 'complete', hostStatus: 'Ready', routerStatus: 'Ready', codeLanes: [],
        // Repeated names (several scopes/versions of one operation) and long Unicode names.
        operations: Array.from({ length: size }, (_, index) => ({ name: rng.chance(.2) ? 'gh_shared_' + rng.int(10) : rng.chance(.1) ? '操作_' + index + '_' + 'é'.repeat(rng.int(30)) : 'op_' + deviceId.slice(0, 8) + '_' + index }))
          .concat(size ? [{ name: 'gh_shared_0' }] : []) },
    })),
  };
}

test('1.10 property: the preflight lists operation names within budget, with every omitted name counted', () => {
  let listedAll = 0, trimmed = 0;
  for (const seed of [5, 23, 131, 1009, 4111, 16453, 65563, 262187]) {
    const rng = random(seed);
    for (let round = 0; round < 30; round++) {
      const raw = rawDiscovery(rng);
      const discovery = compactDiscovery(raw);
      const before = JSON.stringify(discovery);
      const workingSet = { revision: rng.int(9), routingMode: 'auto', entries: Array.from({ length: rng.int(40) }, (_, index) => ({ entryId: 'e' + index, role: 'reference', label: rng.pick(LABELS).repeat(1 + rng.int(8)) })) };
      const visual = Array.from({ length: rng.int(20) }, (_, index) => ({ obligationId: 'o' + index, title: rng.pick(LABELS).repeat(1 + rng.int(6)), state: 'open' }));
      const content = preflightContent('2026-09-30T06:00:00.000Z', discovery, workingSet, visual);
      const context = `seed ${seed} round ${round}`;
      assert.ok(content.length <= PREFLIGHT_MAX_CHARS, context + ': ' + content.length);
      assert.equal(preflightContent('2026-09-30T06:00:00.000Z', discovery, workingSet, visual), content, context + ': deterministic');
      assert.equal(JSON.stringify(discovery), before, context + ': input not modified');
      const parsed = JSON.parse(content);
      if (typeof parsed.discovery === 'string') continue;
      raw.observations.slice(0, 32).forEach((observation, index) => {
        const all = [...new Set(observation.capabilities.operations.map(operation => operation.name))].sort();
        const listed = parsed.discovery.observations[index].operationNames as string[];
        const marker = listed.at(-1)?.match(MARKER);
        const names = marker ? listed.slice(0, -1) : listed;
        assert.deepEqual(names, all.slice(0, names.length), context + ': a sorted, unique prefix of the catalog names');
        assert.equal(names.length + (marker ? Number(marker[1]) : 0), all.length, context + ': listed names and the omitted count cover the catalog');
        if (marker) { assert.ok(Number(marker[1]) > 0); trimmed++; } else if (all.length) listedAll++;
      });
    }
  }
  assert.ok(listedAll > 10 && trimmed > 10, `both complete and trimmed lists are exercised (${listedAll}, ${trimmed})`);
});

test('1.9 a small catalog is listed in full and the existing sections keep priority over names', () => {
  const raw = { devices: [{ deviceId: 'd' }], observations: [{ targets: { deviceId: 'd', targets: [] }, capabilities: { deviceId: 'd', operations: [{ name: 'gh_save_document' }, { name: 'gh_capture_preview' }, { name: 'gh_save_document' }] } }] };
  const parsed = JSON.parse(preflightContent('t', compactDiscovery(raw), { revision: 0, entries: [] }, []));
  assert.deepEqual(parsed.discovery.observations[0].operationNames, ['gh_capture_preview', 'gh_save_document']);
  // A large catalog never pushes the working set out: names shrink first.
  const large = { ...raw, observations: [{ ...raw.observations[0]!, capabilities: { deviceId: 'd', operations: Array.from({ length: 900 }, (_, index) => ({ name: 'operation_' + String(index).padStart(4, '0') })) } }] };
  const entries = Array.from({ length: 10 }, (_, index) => ({ entryId: 'e' + index, role: 'edit', label: 'Entry ' + index }));
  const content = preflightContent('t', compactDiscovery(large), { revision: 1, entries }, []);
  const trimmed = JSON.parse(content);
  assert.equal(trimmed.workingSet.entries.length, 10);
  const names = trimmed.discovery.observations[0].operationNames as string[];
  assert.match(names.at(-1)!, MARKER);
  assert.ok(names.length > 20, 'the remaining budget is used');
  assert.ok(content.length <= PREFLIGHT_MAX_CHARS && content.length > PREFLIGHT_MAX_CHARS - 40, 'the budget is filled to within one name');
});

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { TargetPresentation } from '../src/target-presentation.js';
import type { TargetList, TargetAddress } from '@aimo/contracts/web';
test('unnamed document aliases stay stable and hosts are not document choices', () => {
  const labels = new TargetPresentation(); const host = '11111111-1111-4111-8111-111111111111';
  const address = (id: string): TargetAddress => ({ kind: 'host_selector', deviceId: 'd', hostInstanceId: host, targetKind: 'Grasshopper', scope: 'GhDocument', documentId: id });
  const ids = ['22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444'];
  const targets: TargetList['targets'] = ids.map(id => ({ target: address(id), displayName: 'unnamed', availability: 'Ready', observation: { state: 'available', observedAt: null } }));
  const list: TargetList = { deviceId: 'd', observedAt: null, completeness: 'complete', targets: [{ target: { kind: 'host_selector', deviceId: 'd', hostInstanceId: host, targetKind: 'Grasshopper', scope: 'Host' }, displayName: 'GH host', availability: 'Ready', observation: { state: 'unknown', observedAt: null } }, ...targets] };
  const first = labels.documents(list); assert.equal(first.length, 3); assert.equal(new Set(first.map(v => v.label)).size, 3);
  const second = labels.documents({ ...list, targets: targets.slice(1) });
  assert.equal(second[0]!.label, first[1]!.label); assert.equal(second[0]!.association, 'Rhino 关联未确认');
});

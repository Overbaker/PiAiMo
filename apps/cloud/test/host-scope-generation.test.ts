// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { TargetAddress, TargetList } from '@aimo/contracts';
import { GH_HOST_SCOPE_GENERATION, mutatingGeneration } from '../src/host-scope-generation.js';

const deviceId = '00000000-0000-4000-8000-000000000001', hostInstanceId = '11111111-1111-4111-8111-111111111111';
const documentId = '22222222-2222-4222-8222-222222222222';
const list = (targets: TargetAddress[], availability: 'Ready' | 'Busy' = 'Ready'): TargetList => ({
  deviceId, observedAt: new Date().toISOString(), completeness: 'complete',
  targets: targets.map(target => ({ target, availability, displayName: 'x', observation: { state: 'available', observedAt: new Date().toISOString() } })),
} as TargetList);

test('GH Host scope uses the constant host generation; Rhino and router targets do not invent one', () => {
  assert.equal(GH_HOST_SCOPE_GENERATION, 1);
  assert.equal(mutatingGeneration({ kind: 'host_selector', deviceId, hostInstanceId, targetKind: 'Grasshopper', scope: 'Host' }), 1);
  assert.equal(mutatingGeneration({ kind: 'host_selector', deviceId, hostInstanceId, targetKind: 'Rhino', scope: 'Host' } as TargetAddress), undefined);
  assert.equal(mutatingGeneration({ kind: 'router_local', deviceId } as TargetAddress), undefined);
});

test('document targets take only a reported, positive generation of the same Ready identity', () => {
  const selector = { kind: 'host_selector', deviceId, hostInstanceId, targetKind: 'Grasshopper', scope: 'GhDocument', documentId } as TargetAddress;
  assert.equal(mutatingGeneration(selector), undefined, 'no observation, no generation');
  assert.equal(mutatingGeneration(selector, list([{ ...selector, targetGeneration: 9 } as TargetAddress])), 9);
  assert.equal(mutatingGeneration(selector, list([{ ...selector, targetGeneration: 9 } as TargetAddress], 'Busy')), undefined);
  assert.equal(mutatingGeneration(selector, list([selector])), undefined, 'an unreported generation is not generation 1');
  const other = { ...selector, documentId: '33333333-3333-4333-8333-333333333333', targetGeneration: 5 } as TargetAddress;
  assert.equal(mutatingGeneration(selector, list([other])), undefined);
});

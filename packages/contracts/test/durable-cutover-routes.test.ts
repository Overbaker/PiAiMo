// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { assertContract, routeRegistry } from '../src/index.js';
import * as web from '../src/web.js';

test('runtime cutover and rollback publish session-only POST contracts at both boundaries', () => {
  for (const operation of ['cutoverProjectRuntime', 'rollbackProjectRuntime']) {
    const route = routeRegistry.find(route => route.operationId === operation)!;
    assert.equal(route.auth, 'session'); assert.equal(route.method, 'POST');
    assert.match(route.path, /^\/api\/v1\/projects\/\{projectId\}\/runtime-/);
    assert.ok(web.routeRegistry.some(candidate => candidate.operationId === operation));
  }
  for (const validate of [assertContract, web.assertContract]) {
    validate('RuntimeCutoverRequest', {}); validate('RuntimeCutoverRequest', { dryRun: true }); validate('RuntimeRollbackRequest', {});
    assert.throws(() => validate('RuntimeCutoverRequest', { dryRun: 'true' }));
    assert.throws(() => validate('RuntimeCutoverRequest', { defaultRuntime: 'durable-1' }));
    assert.throws(() => validate('RuntimeRollbackRequest', { unfreeze: true }));
    const plan = { projectId: 'p', barrierId: 'b', conversationIds: ['c'], runIds: ['r'], abortedRunIds: [], closedConversationIds: [], status: 'draining', startedAt: new Date(0).toISOString(), dryRun: true };
    validate('BarrierPlan', plan);
    assert.throws(() => validate('BarrierPlan', { ...plan, conversationIds: ['c', 'c'] }));
    assert.throws(() => validate('BarrierPlan', { ...plan, status: 'unknown' }));
  }
});

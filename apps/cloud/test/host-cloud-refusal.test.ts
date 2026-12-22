// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { HostApi, HostResult } from '@aimo/host-api';
import { CloudError } from '../src/store.js';
import { createHostServices } from '../src/host/host-services.js';
import { requireHostRecord } from '../src/host/cloud-refusal.js';
import { context, fixture } from './host-l0-fixture.js';

const methods = { admission: ['prepare', 'admit'], executions: ['status', 'wait', 'reconcile', 'cancel', 'get', 'byIdentity', 'unresolved', 'pendingLinks', 'markLinked', 'acknowledgeReceipt'],
  artifacts: ['read', 'authorize', 'store'], snapshot: ['build', 'read', 'refresh', 'pages'], scope: ['read', 'propose', 'apply'],
  questions: ['ask', 'answer'], delivery: ['complete'], progress: ['subscribe'] };

test('unexpected missing-resource CloudErrors become refusals on every L0 path', async () => {
  const f = await fixture();
  try {
    const delegates = Object.fromEntries(Object.keys(methods).map(kind => [kind, new Proxy({}, {
      get: () => async () => requireHostRecord(f.store, `${kind}_record`, 'absent'),
    })])) as unknown as HostApi;
    delegates.environment = async () => requireHostRecord(f.store, 'environment_record', 'absent');
    const host = createHostServices(delegates, f.authority, f.gate);
    for (const [kind, names] of Object.entries(methods)) for (const name of names) {
      const invoke = (host as unknown as Record<string, Record<string, (...args: unknown[]) => Promise<HostResult<unknown>>>>)[kind]![name]!;
      const result = await invoke(context, {}, {});
      assert.equal(result.ok, false, `${kind}.${name}`);
      if (!result.ok) { assert.equal(result.error.code, 'not_found'); assert.match(result.error.message, new RegExp(`Missing ${kind}_record resource`)); }
      assert.equal(f.gate.isAdmissionLocked(context), false);
    }
    f.store.put('environment_record', 'absent', null);
    const environment = await host.environment(context);
    assert.equal(environment.ok, false);
    if (!environment.ok) assert.match(environment.error.message, /environment_record/);
    assert.equal(f.store.all('execution').length, 0);
    assert.equal(f.store.all('dispatch_outbox').length, 0);
  } finally { await f.close(); }
});

test('the L0 boundary catches request/authorization faults and preserves the original CloudError code', async () => {
  const f = await fixture();
  try {
    const delegates = { delivery: { complete: async () => { throw new Error('Unexpected delivery in host fixture'); } }, environment: async () => { throw new CloudError(503, 'storage_missing', 'storage', 'Missing snapshot blob.'); } } as unknown as HostApi;
    const host = createHostServices(delegates, f.authority, f.gate);
    const result = await host.environment(context);
    assert.equal(result.ok, false);
    if (!result.ok) { assert.equal(result.error.code, 'storage_missing'); assert.match(result.error.message, /snapshot blob/); }
    const requestFault = createHostServices(delegates, { ...f.authority, authorize: () => ({ ok: true, value: undefined }),
      device: () => ({ ok: true, value: undefined }), execution: () => ({ ok: true, value: undefined }),
      request: async () => { throw new CloudError(404, 'not_found', 'validation', 'Missing request record.'); } }, f.gate);
    assert.equal((await requestFault.environment(context)).ok, false);
    const unexpected = createHostServices({ delivery: { complete: async () => { throw new Error('Unexpected delivery in host fixture'); } }, environment: async () => { throw new Error('programming error'); } } as unknown as HostApi, f.authority, f.gate);
    await assert.rejects(unexpected.environment(context), /programming error/);
  } finally { await f.close(); }
});

test('admission normalization preserves CloudErrors instead of misclassifying them as schema errors', async t => {
  const f = await fixture();
  try {
    const { operation } = await import('./host-l0-fixture.js');
    const intent = await f.admission.prepare(context, { taskId: 'task', callId: 'read' }, operation);
    assert.ok(intent.ok);
    t.mock.method(f.authority, 'device', () => requireHostRecord(f.store, 'snapshot_target', 'absent'));
    for (const result of [await f.admission.prepare(context, { taskId: 'task', callId: 'read' }, operation),
      await f.admission.admit(context, intent.value)]) {
      assert.equal(result.ok, false);
      if (!result.ok) { assert.equal(result.error.code, 'not_found'); assert.match(result.error.message, /snapshot_target/); }
    }
    assert.equal(f.store.all('execution').length, 0);
  } finally { await f.close(); }
});

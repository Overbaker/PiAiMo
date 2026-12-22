// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { RouterAdapter, ROUTER_KEEP_INPUTS_FEATURE } from '../src/router.js';
import type { RouterPort } from '../src/router.js';
import { ConnectorFailure } from '../src/errors.js';
import { FakeArtifacts, submit } from './helpers.js';

/**
 * host-integration 9.2 (user decision Q2, 2026-09-25): keepInputs is an envelope option of the operation call, not
 * an operation parameter. The Connector forwards it to the Router unchanged, and only to a Router that reports the
 * OperationKeepInputs feature; an older Router would refuse the unknown field after admission.
 */
function router(features: string[] | undefined): RouterPort & { statusCalls: number } {
  const port = {
    statusCalls: 0,
    status: async () => { port.statusCalls++; return features ? { features } : {}; },
    listInstances: async () => [],
    describeCapabilities: async () => ({ Operations: [{ Name: 'test_read', Version: '1.0.0', Scope: 'Host', Mutability: 'ReadOnly', ParameterSchema: { type: 'object' } }] }),
    execute: async () => { throw Error('No host execution expected'); }, sequence: async () => ({}), compose: async () => ({}), getRun: async () => ({}), cancelRun: async () => '',
  };
  return port;
}

test('keepInputs reaches the Router request exactly when the call carries it', async () => {
  for (const keepInputs of [true, false]) {
    const input = await submit({ operationOrCode: { kind: 'operation', name: 'test_read', version: '1.0.0', parameters: {}, keepInputs } });
    const prepared = await new RouterAdapter('device-one', router([ROUTER_KEEP_INPUTS_FEATURE]), new FakeArtifacts()).prepare(input, randomUUID());
    assert.equal(prepared.request.keepInputs, keepInputs);
  }
  const omitted = await new RouterAdapter('device-one', router([ROUTER_KEEP_INPUTS_FEATURE]), new FakeArtifacts()).prepare(await submit(), randomUUID());
  assert.equal('keepInputs' in omitted.request, false, 'an omitted option stays off the wire (the host default applies)');
});

test('keepInputs is refused before dispatch by a Router that does not report the feature', async () => {
  const input = await submit({ operationOrCode: { kind: 'operation', name: 'test_read', version: '1.0.0', parameters: {}, keepInputs: false } });
  await assert.rejects(new RouterAdapter('device-one', router(['CSharpCodePackage']), new FakeArtifacts()).prepare(input, randomUUID()),
    (error: unknown) => error instanceof ConnectorFailure && error.code === 'router_feature_unavailable');
  // Without the option an older Router is still usable.
  const prepared = await new RouterAdapter('device-one', router(undefined), new FakeArtifacts()).prepare(await submit(), randomUUID());
  assert.equal(prepared.request.operationName, 'test_read');
});

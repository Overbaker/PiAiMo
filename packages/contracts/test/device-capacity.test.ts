// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertContract } from '../src/index.js';

const device = { deviceId: 'device', ownerPrincipalId: 'owner', displayName: 'Rhino', connectionState: 'online', connectorVersion: '1.0.0', observedAt: null };

test('Device unknown capacity is additive, integral and non-negative with an optional timestamp', () => {
  for (const fields of [{}, { unknownCapacity: 0 }, { unknownCapacity: 2, unknownSince: '2026-10-05T00:00:00Z' }]) {
    assertContract('Device', { ...device, ...fields });
    assertContract('DeviceList', { devices: [{ ...device, ...fields }] });
  }
  for (const fields of [{ unknownCapacity: -1 }, { unknownCapacity: 1.5 }, { unknownCapacity: '2' }, { unknownSince: 'yesterday' }]) {
    assert.throws(() => assertContract('Device', { ...device, ...fields }));
  }
});

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { OperationOrCode, TargetAddress } from '@aimo/contracts/executor';
import * as connector from '../src/managed-output-policy.js';
import * as cloud from '../../cloud/src/document-save-operations.js';

const target: TargetAddress = { kind: 'host_selector', deviceId: 'device', hostInstanceId: 'host', targetKind: 'Grasshopper', scope: 'GhDocument', documentId: 'doc' };
const call: OperationOrCode = { kind: 'operation', name: 'gh_export_snapshot', version: '1.0.0', parameters: { Path: 'aimo-managed-output' } };

test('E10 cloud and connector classify snapshot exports separately from save-as', () => {
  assert.equal(connector.managedOutputPolicy('host', call.name, call.version, 'GhDocument')?.effect, 'snapshot_export');
  assert.equal(connector.managedOutputPolicy('host', 'gh_save_document', '1.1.0', 'GhDocument')?.effect, 'save_as');
  assert.equal(cloud.managedOutputError(call, target, { name: 'Original_Backup.gh' }), undefined);
});

test('E10 seeded names, versions, paths and generations have identical safe admission in Cloud and Connector', () => {
  let seed = 50219;
  const next = (n: number) => ((seed = seed * 16807 % 2147483647) % n);
  for (let i = 0; i < 400; i++) {
    const name = ['Original_Backup.gh', 'wrong.ghx', '../escape.gh', 'folder\\escape.gh', 'bad.3dm'][next(5)]!;
    const version = ['1.0.0', '1.1.0', '9.9.9'][next(3)]!;
    const Path = ['aimo-managed-output', 'D:\\source.gh', '../escape.gh', '', undefined][next(5)];
    const output = next(4) ? { name } : undefined;
    const candidate = { ...call, version, parameters: { ...(Path === undefined ? {} : { Path }) }, expectedGeneration: next(100) + 1 };
    const expected = version !== '1.0.0' ? 'managed_output_unsupported_version' : !output ? 'managed_output_missing' : name !== 'Original_Backup.gh' ? 'managed_output_name_invalid' : Path !== 'aimo-managed-output' ? 'managed_output_path_forbidden' : undefined;
    const a = cloud.managedOutputError(candidate, target, output);
    const b = connector.managedOutputError(candidate, target, output);
    assert.deepEqual(a, b, `seed=${seed}`);
    assert.equal(a?.code, expected, `seed=${seed}`);
  }
});

test('managed exports cannot hide in sequences or use the wrong target', () => {
  for (const policy of [cloud, connector]) {
    assert.equal(policy.managedOutputError({ kind: 'sequence', onFailure: 'Abort', steps: [call] }, target)?.code, 'managed_output_path_forbidden');
    assert.equal(policy.managedOutputError(call, { ...target, scope: 'GhComponent', componentId: 'component' } as TargetAddress, { name: 'backup.gh' })?.code, 'managed_output_path_forbidden');
  }
});

test('the complete Cloud and Connector managed-file policy copies stay identical', () => {
  assert.equal(readFileSync(new URL('../src/managed-output-policy.ts', import.meta.url), 'utf8'), readFileSync(new URL('../../cloud/src/managed-output-policy.ts', import.meta.url), 'utf8'));
});

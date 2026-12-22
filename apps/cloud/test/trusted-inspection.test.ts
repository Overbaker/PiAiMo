// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CapabilityCatalog, OperationCapability, OperationOrCode, TargetAddress } from '@aimo/contracts';
import * as policy from '../src/visual-policy.js';

const target: TargetAddress = { kind: 'host_selector', deviceId: 'device', hostInstanceId: 'host', targetKind: 'Grasshopper', scope: 'GhDocument', documentId: 'doc' };
const op = (name = 'gh_get_graph'): OperationCapability => ({ name, version: '1.0.0', source: 'host', scope: 'GhDocument', targetKind: 'Grasshopper', mutability: 'read_only', parameterSchema: {}, fileParameterPointers: [], description: '' });
const catalog = (): CapabilityCatalog => ({ deviceId: 'device', catalogHash: 'hash', observedAt: new Date().toISOString(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: [op()], codeLanes: ['GhCode'], supportsHostContinuation: false });
const call: OperationOrCode = { kind: 'operation', name: 'gh_get_graph', version: '1.0.0', parameters: {} };

test('only observations for this device can exempt an inspection from visual change guards', () => {
  const observed = catalog();
  assert.equal(policy.changesVisualResult(call, target, observed), false);
  observed.deviceId = 'another-device';
  assert.equal(policy.changesVisualResult(call, target, observed), true);
});

test('E9 seeded identity and mixed-step mutations never turn untrusted calls into inspections', () => {
  let seed = 90421;
  const next = (n: number) => ((seed = seed * 16807 % 2147483647) % n);
  for (let i = 0; i < 240; i++) {
    const observed = catalog(); let candidate = structuredClone(call);
    const mutation = next(13);
    switch (mutation) {
      case 1: observed.operations[0]!.source = 'router'; break;
      case 2: observed.operations[0]!.version = '2.0.0'; break;
      case 3: observed.operations[0]!.scope = 'GhComponent'; break;
      case 4: observed.operations[0]!.mutability = 'mutating'; break;
      case 5: observed.operations[0]!.mutability = 'unknown'; break;
      case 6: candidate = { kind: 'sequence', onFailure: 'Abort', steps: [candidate as any, { kind: 'code', lane: 'GhCode', codeArtifactRef: { artifactId: 'read-only-assertion', version: 1 } }] }; break;
      case 7: candidate = { kind: 'code', lane: 'GhCode', codeArtifactRef: { artifactId: 'read-only-assertion', version: 1 } }; break;
      case 8: observed.operations[0]!.targetKind = 'Rhino'; break;
      case 9: observed.deviceId = 'other'; break;
      case 10: observed.operations.push(op()); break;
      case 11: observed.completeness = 'unknown'; break;
      case 12: observed.operations.push({ ...op('write'), mutability: 'mutating' }); candidate = { kind: 'sequence', onFailure: 'Abort', steps: [candidate as any, { kind: 'operation', name: 'write', version: '1.0.0', parameters: { readOnly: true } }] }; break;
    }
    assert.equal(policy.isTrustedReadOnlyInspection(candidate, target, observed), mutation === 0, `seed=${seed} mutation=${mutation}`);
    assert.equal(policy.changesVisualResult(candidate, target, observed), mutation !== 0);
  }
  assert.equal(policy.isTrustedReadOnlyInspection({ kind: 'sequence', onFailure: 'Abort', steps: [call as any, call as any] }, target, catalog()), true);
  assert.equal(policy.isTrustedReadOnlyInspection({ kind: 'sequence', onFailure: 'Abort', steps: [] }, target, catalog()), false);
});

test('code refusal alternatives list only exact observed read-only operations for the target', () => {
  const observed = catalog();
  observed.operations.push(op('gh_get_component_info'), { ...op('wrong-source'), source: 'router' }, { ...op('wrong-scope'), scope: 'GhComponent' }, { ...op('write'), mutability: 'mutating' });
  assert.deepEqual(policy.observedReadOnlyOperations(target, observed), ['gh_get_component_info@1.0.0', 'gh_get_graph@1.0.0']);
});

test('a partial catalog still attests to the exact read-only entries it did observe', () => {
  const observed = catalog(); observed.completeness = 'partial';
  assert.equal(policy.isTrustedReadOnlyInspection(call, target, observed), true);
  assert.equal(policy.changesVisualResult(call, target, observed), false);
});

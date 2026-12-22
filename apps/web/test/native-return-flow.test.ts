// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasDocumentActionReceipt, DesignNativeModuleOrigin, DesignNativeModuleReturnReceipt } from '@aimo/contracts/web';
import { ApiClient } from '../src/api.js';
import { publishNativeChanges } from '../src/design-canvas/native-return-flow.js';

const origin: DesignNativeModuleOrigin = { moduleRef: { moduleId: 'module', version: 1 }, moduleRevision: 0, currentVersion: 1, snapshotRef: { artifactId: 'baseline', version: 1 }, sourceTarget: { kind: 'host_selector', deviceId: 'device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Grasshopper', scope: 'GhDocument', documentId: '22222222-2222-4222-8222-222222222222' }, generation: 4 };
function setup() {
  const values = new Map<string, string>(), api = new ApiClient();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
  return { api, values, storage };
}

test('capture interruption retains the exact target, IDs and original area for a later attempt', async () => {
  const f = setup(); const captures: unknown[] = [], publications: unknown[] = []; let fail = true;
  f.api.request = async <T>(operation: string, options?: any) => { if (operation === 'getDesignNativeModuleOrigin') return origin as T; publications.push(options.body); return { verification: 'source_only' } as T; };
  const capture = async (target: unknown, id: string, area?: string) => { captures.push({ target, id, area }); if (fail) { fail = false; throw Error('receipt lost'); } return { action: 'snapshot', executionId: 'execution', artifactRefs: [{ artifactId: 'snapshot', version: 1 }] } as CanvasDocumentActionReceipt; };
  const options = { ...f, key: 'owner.project.module', moduleId: 'module', version: 1, areaId: 'original', capture, check: () => {} };
  await assert.rejects(publishNativeChanges(options), /receipt lost/);
  await publishNativeChanges({ ...options, areaId: 'other' });
  assert.deepEqual(captures[1], captures[0]); assert.deepEqual(captures[0], { target: { ...origin.sourceTarget, targetGeneration: 4 }, id: (captures[0] as any).id, area: 'original' });
  assert.equal(publications.length, 1); assert.equal(f.values.size, 0);
});

test('publication response loss or conflict never causes another capture or silently changes the accepted baseline', async () => {
  const f = setup(); let captures = 0, lookups = 0, attempts = 0; const bodies: unknown[] = [];
  f.api.request = async <T>(operation: string, options?: any) => {
    if (operation === 'getDesignNativeModuleOrigin') { lookups++; return origin as T; }
    bodies.push(options.body); if (++attempts < 3) throw Error(attempts === 1 ? 'network lost' : 'module stale');
    return { verification: 'source_only' } as T;
  };
  const capture = async () => { captures++; return { action: 'snapshot', executionId: 'execution', artifactRefs: [{ artifactId: 'snapshot', version: 1 }] } as CanvasDocumentActionReceipt; };
  const options = { ...f, key: 'key', moduleId: 'module', version: 1, capture, check: () => {} };
  await assert.rejects(publishNativeChanges(options)); await assert.rejects(publishNativeChanges(options)); await publishNativeChanges(options);
  assert.equal(captures, 1); assert.equal(lookups, 1); assert.deepEqual(bodies[1], bodies[0]); assert.deepEqual(bodies[2], bodies[0]);
});

test('stale selected versions and failure to save recovery data stop before capture', async () => {
  const f = setup(); let captures = 0;
  const options = { ...f, key: 'key', moduleId: 'module', version: 1, capture: async () => { captures++; throw Error('unexpected capture'); }, check: () => {} };
  f.api.request = async <T>() => ({ ...origin, currentVersion: 2 }) as T;
  await assert.rejects(publishNativeChanges(options), /新版本/);
  f.api.request = async <T>() => origin as T;
  f.storage.setItem = () => { throw Error('quota'); };
  await assert.rejects(publishNativeChanges(options), /恢复信息/); assert.equal(captures, 0);
});

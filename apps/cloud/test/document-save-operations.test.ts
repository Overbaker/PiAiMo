// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CapabilityCatalog, TargetAddress } from '@aimo/contracts';
import { DOCUMENT_SAVE, managedSaveSuffix, saveAsCall } from '../src/document-save-operations.js';

const rhino: TargetAddress = { kind: 'host_selector', deviceId: 'd', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '22222222-2222-4222-8222-222222222222' };
const capability = (name: string, version: string) => ({ name, version, source: 'host' as const, targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, mutability: 'mutating' as const, parameterSchema: { type: 'object', properties: { Path: { type: 'string' } } }, fileParameterPointers: [], description: '' });
const catalog = (...operations: ReturnType<typeof capability>[]): CapabilityCatalog => ({ deviceId: 'd', catalogHash: 'sha256:' + 'a'.repeat(64), observedAt: new Date().toISOString(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations, codeLanes: [], supportsHostContinuation: false });

test('the merged save is a save-as only when it names a Path; legacy save-as names always are (host-integration 9.4)', () => {
  assert.equal(managedSaveSuffix({ name: 'save_document', version: '1.1.0', parameters: { Path: 'aimo-managed-output' } }), '.3dm');
  assert.equal(managedSaveSuffix({ name: 'gh_save_document', version: '1.1.0', parameters: { Path: 'aimo-managed-output' } }), '.gh');
  assert.equal(managedSaveSuffix({ name: 'save_document', version: '1.1.0', parameters: {} }), undefined);
  assert.equal(managedSaveSuffix({ name: 'gh_save_document', version: '1.1.0', parameters: { Path: '' } }), undefined);
  // An arbitrary path is still a save-as, so the caller must pair it with the managed output (and is refused otherwise).
  assert.equal(managedSaveSuffix({ name: 'save_document', version: '1.1.0', parameters: { Path: 'C:\\x.3dm' } }), '.3dm');
  assert.equal(managedSaveSuffix({ name: 'save_document_as', version: '1.0.0', parameters: { Path: 'aimo-managed-output' } }), '.3dm');
  assert.equal(managedSaveSuffix({ name: 'gh_save_document_as', version: '1.0.0', parameters: {} }), '.gh');
  // The pre-9.4 in-place save has no Path and is never a save-as.
  assert.equal(managedSaveSuffix({ name: 'save_document', version: '1.0.0', parameters: {} }), undefined);
  assert.equal(managedSaveSuffix({ name: 'capture_viewport', version: '1.1.0', parameters: { Path: 'x' } }), undefined);
});

test('save-as prefers the merged operation and falls back to the legacy one only when that is all the host advertises', () => {
  const merged = capability(DOCUMENT_SAVE.Rhino.name, DOCUMENT_SAVE.Rhino.version);
  const legacy = capability(DOCUMENT_SAVE.Rhino.legacySaveAs.name, DOCUMENT_SAVE.Rhino.legacySaveAs.version);
  assert.deepEqual(saveAsCall('Rhino', catalog(merged, legacy), rhino), { kind: 'operation', name: 'save_document', version: '1.1.0', parameters: { Path: 'aimo-managed-output' } });
  assert.deepEqual(saveAsCall('Rhino', catalog(legacy), rhino), { kind: 'operation', name: 'save_document_as', version: '1.0.0', parameters: { Path: 'aimo-managed-output' } });
  assert.equal(saveAsCall('Rhino', catalog(), rhino).name, 'save_document');
  assert.equal(saveAsCall('Rhino', undefined, rhino).name, 'save_document');
});

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ExecutionReceipt, HostContext, HostResult, ScopeDocument, UnresolvedExecution } from '@aimo/host-api';
import { Store } from '../src/store.js';
import { capabilityProfileKey, catalogHash } from '../src/host/catalog.js';
import { ConversationSnapshotService, type SnapshotDependencies } from '../src/host/snapshot-service.js';
import type { SnapshotDiscovery } from '../src/host/snapshot.js';
import type { InstalledTarget } from '../src/host/target-refs.js';

export const context: HostContext = { tenant: 'tenant', principalId: 'alice', projectId: 'project', conversationId: 'conversation' };
export function value<T>(result: HostResult<T>): T {
  assert.ok(result.ok, JSON.stringify(result));
  return result.value;
}

export function discovery(count = 1): SnapshotDiscovery {
  return {
    devices: [{ deviceId: 'device', displayName: 'Workstation', connectionState: 'online', connectorVersion: '1', observedAt: null, ownerPrincipalId: 'alice' }],
    profiles: [{ deviceId: 'device', host: 'host', profile: { hostManifestFingerprint: 'Rhino8/plugin1', connectorPolicyVersion: '1', routerProtocol: '3', routerFeatures: [] } }],
    observations: [{ targets: { deviceId: 'device', observedAt: null, completeness: 'complete',
      targets: Array.from({ length: count }, (_, index) => ({ target: { kind: 'host_selector', deviceId: 'device', hostInstanceId: 'host',
        targetKind: 'Rhino', scope: 'RhinoDocument', documentId: `document-${index}`, targetGeneration: 0 },
        observation: { state: 'available', observedAt: null }, availability: 'Ready', displayName: `Document ${index}` })),
    }, capabilities: { deviceId: 'device', catalogHash: 'sha256:' + '0'.repeat(64), completeness: 'complete', observedAt: null,
      routerStatus: 'Ready', hostStatus: 'Ready', codeLanes: ['CSharpCode'], supportsHostContinuation: false,
      operations: [{ name: 'save', version: '1', source: 'host', scope: 'RhinoDocument', targetKind: 'Rhino',
        parameterSchema: { type: 'object' }, fileParameterPointers: [], description: 'Save' }],
    } }],
  };
}

export function fixture(input = discovery()) {
  const directory = mkdtempSync(join(import.meta.dirname, '.snapshot-'));
  let store = new Store(directory, true);
  let crash: string | undefined;
  let calls = 0;
  let denied = false;
  let service: ConversationSnapshotService;
  const scope: ScopeDocument = { revision: 0, entries: [] };
  const installed = new Map<string, InstalledTarget>();
  const unresolved: UnresolvedExecution[] = [];
  const hidden = new Set<string>();
  const receipts = new Map<string, ExecutionReceipt>();
  const records = {
    get: <T>(bucket: string, key: string) => store.get<T>(bucket, key),
    put(bucket: string, key: string, data: unknown) {
      store.put(bucket, key, data);
      if (crash === bucket) { crash = undefined; throw new Error('crash'); }
    },
    transaction<T>(work: () => T): T {
      const result = store.transaction(work);
      if (crash === 'committed') { crash = undefined; throw new Error('crash after commit'); }
      return result;
    },
  };
  const dependencies: SnapshotDependencies = {
    async discover() {
      calls++;
      if (crash === 'discovery') { crash = undefined; throw new Error('crash during discovery'); }
      return structuredClone(input);
    },
    async authorize() { return denied ? { ok: false, error: { code: 'unauthorized', message: 'Revoked' } } : { ok: true, value: undefined }; },
    authorizeCommit() { return denied ? { ok: false, error: { code: 'unauthorized', message: 'Revoked' } } : { ok: true, value: undefined }; },
    async scope() { return structuredClone(scope); },
    async installed(_context, target) {
      return installed.get(target.targetRef) ?? { incarnation: target.incarnation, generation: target.generation ?? undefined, available: true,
        profileKey: capabilityProfileKey(input.profiles[0]!.profile), catalogHash: catalogHash(input.observations[0]!.capabilities) };
    },
    async unresolved() { return structuredClone(unresolved); },
    async receipt(_context, executionId, receiptId) {
      const receipt = receipts.get(executionId);
      return receipt?.receiptId === receiptId ? structuredClone(receipt) : undefined;
    },
    async visible(actor, execution) { return actor.principalId === 'alice' && !hidden.has(execution.executionId); },
  };
  service = new ConversationSnapshotService(records, dependencies);
  return {
    input, scope, installed, unresolved, hidden, receipts, dependencies, records,
    get store() { return store; }, get service() { return service; }, get calls() { return calls; },
    revoke() { denied = true; }, crashAt(boundary: string) { crash = boundary; },
    reopen() { store.close(); store = new Store(directory); service = new ConversationSnapshotService(records, dependencies); },
    close() { store.close(); rmSync(directory, { recursive: true, force: true }); },
  };
}

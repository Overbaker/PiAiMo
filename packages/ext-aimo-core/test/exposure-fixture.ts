// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { HostSnapshot } from '@aimo/host-api';
import { fixture } from './durable-codemode-helpers.js';
import { IdentityDoc } from '../src/documents.js';
import { executeTool } from '../src/tools/execute.js';
import { identity, ctx } from './helpers.js';

export function snapshot(version = '1', catalogHash = 'hash', size = 1): HostSnapshot {
  const operations = Array.from({ length: size }, (_, index) => ({
    name: index ? `operation-${index}` : 'write', version, source: 'host', targetKind: 'Grasshopper', scope: 'GhDocument',
    parameterSchema: { type: 'object', properties: { value: { type: 'number' } }, required: ['value'], additionalProperties: false },
    resultSchema: { type: 'object', properties: { applied: { type: 'boolean' } }, required: ['applied'] },
  }));
  return {
    document: { snapshotId: 'snapshot', contentHash: 'content', schemaVersion: 1, completeness: 'complete', catalogs: [{ profileKey: 'profile', catalogHash }] },
    targets: [{ targetRef: 'target', profileKey: 'profile', incarnation: 'incarnation', generation: 1,
      deviceId: 'device', host: 'host', documentId: 'document', displayName: 'document' }],
    operationIndex: operations.map((operation, index) => ({ profileKey: 'profile', name: operation.name, version, scope: operation.scope,
      lane: operation.source, mutability: 'mutating', schemaRef: `/snapshot/operation-${index}.json#/parameterSchema` })),
    pages: operations.map((operation, index) => ({ path: `/snapshot/operation-${index}.json`, content: JSON.stringify(operation) })),
    observedScopeRevision: 1, offlineDeviceIds: [],
  };
}

export async function exposureFixture() {
  const f = await fixture();
  let committed = snapshot();
  let prepares = 0, admissions = 0, discovery = 0;
  let refusal: 'unauthorized' | 'scope_forbidden' | 'generation_basis_missing' | 'schema_invalid' | undefined;
  const intents: unknown[] = [];
  f.host.snapshot = {
    read: async () => ({ ok: true, value: structuredClone(committed) }),
    build: async () => { discovery++; throw new Error('Live discovery is forbidden'); },
    refresh: async () => { discovery++; throw new Error('Implicit refresh is forbidden'); },
    pages: async () => { throw new Error('Projection must read the committed pages'); },
  };
  f.host.admission = {
    prepare: async (_context, identity, input) => {
      prepares++; intents.push({ identity, input });
      if (refusal) return { ok: false, error: { code: refusal, message: refusal } };
      return { ok: true, value: { identity, input, identityKey: `identity:${identity.callId}`, commandDigest: JSON.stringify(input), normalizedCommand: input } };
    },
    admit: async (_context, intent) => {
      admissions++;
      let entry = f.ledger.get(intent.identityKey);
      const existing = !!entry;
      if (!entry) {
        entry = { executionId: `execution-${f.ledger.size + 1}`, identityKey: intent.identityKey, commandDigest: intent.commandDigest,
          targetRef: intent.input.targetRef, incarnation: 'incarnation', linkState: 'linked', progress: { stage: 'admitted', elapsedMs: 0, lastObservedAt: '', uiThread: 'unknown' } };
        f.ledger.set(intent.identityKey, entry);
      }
      return { ok: true, value: { executionId: entry.executionId, identityKey: entry.identityKey, targetRef: entry.targetRef, status: existing ? 'existing' : 'admitted' } };
    },
  };
  await f.session.commit(async tx => { Object.assign(await tx.doc(IdentityDoc, f.conversation.id), identity); }, ctx);
  const execute = executeTool(f.host);
  f.registrations[f.registrations.findIndex(tool => tool.name === 'aimo_execute')] = execute;
  return { ...f, execute, setSnapshot: (value: HostSnapshot) => { committed = value; }, snapshot: () => committed,
    setRefusal: (value: typeof refusal) => { refusal = value; }, intents,
    counts: () => ({ prepares, admissions, discovery }), close: () => f.session.close(ctx) };
}

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT } from '../../../packages/durable-host/test/pi-support.js';
import { createSession, defineTask, MemoryStorage } from '../../../packages/durable-host/test/pi-support.js';
import type { HostContext, ExecuteInput, ExecutionIntent } from '@aimo/host-api';
import type { ExecutionRecord } from '../src/records.js';
import { Store } from '../src/store.js';
import { Auth } from '../src/auth.js';
import { SessionHostAuthority } from '../src/host/authorization.js';
import { ConversationGate, success } from '../src/host/conversation-gate.js';
import { ExecutionIdentityLedger } from '../src/host/execution-identity.js';
import { DurableExecutionLinks, type TrackerInput } from '../src/host/durable-links.js';
import { ExecutionLinkReconciler, type AdmissionBoundary } from '../src/host/link-reconciler.js';
import { HostAdmissionService, type ResolvedHostTarget } from '../src/host/admission-service.js';
import { targetIncarnation } from '../src/host/target-refs.js';

export const context: HostContext = { tenant: 'tenant', principalId: 'principal', projectId: 'project', conversationId: 'conversation' };
export const actor = { kind: 'user' as const, principalId: 'principal', sessionId: '', csrfToken: '' };
export const operation: ExecuteInput = { targetRef: 'target', call: { kind: 'operation', name: 'read', version: '1' } };
export const write: ExecuteInput = { targetRef: 'target', call: { kind: 'operation', name: 'write', version: '1', expectedGeneration: 1 } };
export const resolved: ResolvedHostTarget = {
  target: { kind: 'host_selector', deviceId: 'device', hostInstanceId: '00000000-0000-4000-8000-000000000001', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '00000000-0000-4000-8000-000000000003' }, incarnation: '',
  catalog: { deviceId: 'device', catalogHash: 'sha256:' + '0'.repeat(64), completeness: 'complete', observedAt: new Date(0).toISOString(),
    routerStatus: 'Ready', hostStatus: 'Ready', supportsHostContinuation: false, codeLanes: ['CSharpCode'],
    operations: ['read', 'write'].map(name => ({ name, version: '1', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument',
      description: name, fileParameterPointers: [], parameterSchema: { type: 'object', additionalProperties: false },
      mutability: name === 'read' ? 'read_only' : 'mutating' })),
  },
};
resolved.incarnation = targetIncarnation(resolved.target);
const tracker = defineTask<TrackerInput, { phase: 'await' }, void>({
  name: 'aimo.host-execution', version: 1, initial: () => ({ phase: 'await' }),
  phases: { await: async () => {} }, abort: async () => {},
});

export async function fixture() {
  const directory = mkdtempSync(join(import.meta.dirname, './.host-l0-'));
  let store = new Store(directory, true);
  const memory = new MemoryStorage();
  let session = createSession(memory);
  const conversation = await session.commit(tx => tx.createConversation({ ownership: { kind: 'ownerless' } }), BACKGROUND_CONTEXT);
  const errors: unknown[] = [];
  let creates = 0;
  let scope: 'reference' | 'editable' | undefined = 'editable';
  let crash: AdmissionBoundary | undefined;
  let code = 'return 1;';
  let auth = new Auth(store, [{ principalId: 'principal', accountName: 'test', displayName: 'Test', google: { email: 'test@gmail.com' }, projectIds: ['project'] }]);
  store.put('device', 'device', { device: { deviceId: 'device', ownerPrincipalId: 'principal', connectionState: 'online' } });
  const authority = new SessionHostAuthority({ conversationRecord: (_actor: unknown, id: string) => { if (id !== 'conversation') throw new Error('Unknown conversation'); return { summary: { projectId: 'project' } }; } } as never,
    { authorize: (...args) => auth.authorize(...args), useDevice: (...args) => auth.useDevice(...args) }, () => actor, projectId => projectId === 'project' ? 'tenant' : undefined);
  const gate = new ConversationGate();
  let ledger!: ExecutionIdentityLedger;
  let bridge!: InstanceType<typeof DurableExecutionLinks>;
  let reconciler!: ExecutionLinkReconciler;
  let admission!: HostAdmissionService;
  const create = (_context: HostContext, intent: ExecutionIntent) => {
    creates++;
    const executionId = `execution-${creates}`;
    const record: ExecutionRecord = {
      submit: { executionId, projectId: 'project', conversationId: 'conversation', runId: 'run', agentId: 'task', requestDigest: intent.commandDigest,
        deadlineUtc: new Date(Date.now() + 60_000).toISOString(), target: resolved.target, operationOrCode: { kind: 'operation', name: 'read', version: '1', parameters: {} }, inputBindings: [] },
      snapshot: { executionId, revision: 0, dispatchState: 'pending', cancelState: 'none', outcome: 'unknown', resultCompleteness: 'pending',
        targetObservation: { state: 'unknown', observedAt: null }, artifactRefs: [] }, toolCallId: intent.identity.callId,
      toolDigest: intent.commandDigest, sent: false, cancelRequested: false,
    };
    store.put('execution', executionId, record);
    store.put('host_execution_target', executionId, { targetRef: 'target', incarnation: resolved.incarnation });
    return executionId;
  };
  const wire = () => {
    ledger = new ExecutionIdentityLedger(store, 'pair');
    bridge = new DurableExecutionLinks(session, tracker, () => 'target', () => conversation.id, () => BACKGROUND_CONTEXT);
    reconciler = new ExecutionLinkReconciler(ledger, bridge, error => errors.push(error));
    admission = new HostAdmissionService(authority, gate, ledger, reconciler, {
      commitIntent: (context, intent) => bridge.commitIntent(context, intent),
      discovery: () => ({ capabilities: resolved.catalog, targets: { deviceId: 'device', completeness: 'complete', observedAt: null,
        targets: [{ target: resolved.target, availability: 'Ready', displayName: 'Fixture document', observation: { state: 'available', observedAt: null } }] } }),
      target: async () => success(resolved), scope: async () => success({ revision: 0, entries: scope ? [{ targetRef: 'target', role: scope }] : [] }),
      scopeCurrent: () => success({ revision: 0, entries: scope ? [{ targetRef: 'target', role: scope }] : [] }),
      receipt: async () => ({ receiptId: 'predecessor', outcome: 'succeeded', generation: 7, artifacts: [], report: {} }),
      code: async () => code, createExecution: create,
      crash: boundary => { if (boundary === crash) { crash = undefined; throw new Error(`crash:${boundary}`); } },
    });
  };
  wire();
  await reconciler.start();
  return {
    get store() { return store; }, get ledger() { return ledger; }, get admission() { return admission; },
    get bridge() { return bridge; }, get reconciler() { return reconciler; }, get session() { return session; },
    authority, gate, memory, conversation, auth, errors,
    get creates() { return creates; },
    setScope(value: typeof scope) { scope = value; }, setCrash(value: AdmissionBoundary) { crash = value; }, setCode(value: string) { code = value; },
    async reopen() {
      await reconciler.close(); store.close(); store = new Store(directory);
      auth = new Auth(store, [{ principalId: 'principal', accountName: 'test', displayName: 'Test', google: { email: 'test@gmail.com' }, projectIds: ['project'] }]);
      session = createSession(memory); wire(); await reconciler.start();
    },
    async admit(callId = 'call', input = operation) {
      const prepared = await admission.prepare(context, { taskId: 'task', callId }, input);
      assert.equal(prepared.ok, true); if (!prepared.ok) throw new Error(prepared.error.message);
      return admission.admit(context, prepared.value);
    },
    async close() { await reconciler.close(); await session.close(BACKGROUND_CONTEXT); store.close(); rmSync(directory, { recursive: true, force: true }); },
  };
}

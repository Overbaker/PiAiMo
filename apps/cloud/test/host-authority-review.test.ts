// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ConversationWorkingSet, DiscoveryResult, TargetAddress } from '@aimo/contracts';
import type { ExecuteInput, HostResult } from '@aimo/host-api';
import { createSessionHostServices } from '../src/host/session-services.js';
import { success } from '../src/host/conversation-gate.js';
import { targetIncarnation, targetReference } from '../src/host/target-refs.js';
import type { ExecutionRecord } from '../src/records.js';
import { context, fixture, actor, resolved } from './host-l0-fixture.js';

const value = <T>(result: HostResult<T>): T => { assert.ok(result.ok, result.ok ? '' : result.error.message); return result.value; };
const gh: TargetAddress = { kind: 'host_selector', deviceId: 'device', hostInstanceId: '00000000-0000-4000-8000-000000000001', targetKind: 'Grasshopper', scope: 'GhDocument', documentId: '00000000-0000-4000-8000-000000000002' };
const rhino: TargetAddress = { kind: 'host_selector', deviceId: 'device', hostInstanceId: '00000000-0000-4000-8000-000000000001', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '00000000-0000-4000-8000-000000000003' };
const ref = (target: TargetAddress) => targetReference(target.deviceId, targetIncarnation(target));

async function ghFixture(component = false) {
  const target: TargetAddress = component ? { ...gh, scope: 'GhComponent', componentId: '00000000-0000-4000-8000-000000000004' } as TargetAddress : gh;
  const f = await fixture();
  const observed = [target, rhino].map(target => ({ targetRef: ref(target), incarnation: targetIncarnation(target), generation: 1,
    deviceId: 'device', host: 'Rhino', documentId: target.kind === 'host_selector' ? target.documentId : '', displayName: '', profileKey: 'profile' }));
  let entries: ConversationWorkingSet['entries'] = [{ entryId: 'gh', target, role: 'edit', label: 'GH' }];
  const catalog = { ...resolved.catalog, codeLanes: ['GhCode' as const], operations: ['gh_run_solution', 'gh_build_graph', 'gh_associate_rhino_document'].map(name => ({
    ...resolved.catalog.operations[1]!, name, source: 'host' as const, targetKind: 'Grasshopper' as const, scope: 'GhDocument' as const,
    parameterSchema: { type: 'object' as const },
  })) };
  const discovery: DiscoveryResult = { capabilities: catalog, targets: { deviceId: 'device', completeness: 'complete', observedAt: null,
    targets: [target, rhino].map((target, index) => ({ target, availability: 'Ready', displayName: '', filePath: index === 0 ? 'D:\\project\\definition.gh' : 'D:\\project\\output.3dm', observation: { state: 'available', observedAt: null } })),
    relationships: [{ hostInstanceId: '00000000-0000-4000-8000-000000000001', ghDocumentId: '00000000-0000-4000-8000-000000000002', rhinoDocumentId: '00000000-0000-4000-8000-000000000003', source: 'native', observedAt: new Date(0).toISOString() }] } };
  const sent: ExecutionRecord[] = [];
  const sessions = {
    store: f.store, auth: f.auth, artifacts: { createCode: () => ({ artifactId: 'code-artifact', version: 1 }) },
    conversationRecord: () => ({ summary: { projectId: 'project' } }),
    getWorkingSet: () => ({ conversationId: context.conversationId, revision: 0, routingMode: 'auto', updatedAt: new Date(0).toISOString(), entries }),
    getExecutionResult: (_actor: unknown, id: string) => ({ snapshot: f.store.get<ExecutionRecord>('execution', id)!.snapshot, report: null, sourceEvidence: 'unresolved' }),
    devices: { observed: () => discovery, submit(record: ExecutionRecord) { sent.push(record); record.sent = true; f.store.put('execution', record.submit.executionId, record); }, control() {} },
  };
  f.store.put('run', 'run', { principalId: 'principal', projectId: 'project', run: { runId: 'run', conversationId: context.conversationId } });
  const runtime = createSessionHostServices({ sessions: sessions as never, snapshot: {
    observedTargets: async () => success(observed),
    checkTarget: async (_context: unknown, targetRef: string) => {
      const found = observed.find(target => target.targetRef === targetRef);
      return found ? success(found) : { ok: false, error: { code: 'target_unknown', message: 'Unknown target' } };
    },
  } as never, durable: f.bridge, pairId: 'pair', actor: () => actor, tenantOfProject: () => 'tenant',
    runForTask: () => 'run', code: async () => 'return;', approvalMode: () => 'ask', createdTarget: () => false,
    scopeDecisionAuthorized: () => false, interactions: { delivery: { complete: async () => { throw new Error('Unexpected delivery in host fixture'); } } } as never, deliverReceipt: async () => {}, onError: error => { throw error; },
  });
  await runtime.start();
  return { f, runtime, sent, target, discovery, setOutput(role?: 'reference' | 'edit' | 'output') {
    entries = [entries[0]!, ...(role ? [{ entryId: 'rhino', target: rhino, role, label: 'Rhino' }] : [])];
  }, async close() { await runtime.close(); await f.close(); } };
}

for (const call of [
  { kind: 'operation', name: 'gh_run_solution', version: '1', expectedGeneration: 1 },
  { kind: 'sequence', steps: [{ kind: 'operation', name: 'gh_build_graph', version: '1' }], expectedGeneration: 1 },
  { kind: 'code', lane: 'GhCode', source: 'return;', description: 'solve', expectedGeneration: 1 },
  { kind: 'operation', name: 'gh_associate_rhino_document', version: '1', parameters: { Persist: true }, expectedGeneration: 1 },
] as const) test(`GH ${call.kind} effects require scoped Rhino write authority and bind the admitted command`, async () => {
  const f = await ghFixture(call.kind === 'code');
  const input = { targetRef: ref(f.target), call } as ExecuteInput;
  try {
    for (const role of [undefined, 'reference'] as const) {
      f.setOutput(role);
      const result = await f.runtime.host.admission.prepare(context, { taskId: 'task', callId: 'solve' }, input);
      assert.ok(!result.ok); assert.equal(result.error.code, 'scope_forbidden');
      assert.equal(f.f.store.all('execution').length, 0); assert.equal(f.f.store.all('dispatch_outbox').length, 0);
    }
    f.setOutput('output');
    const intent = value(await f.runtime.host.admission.prepare(context, { taskId: 'task', callId: 'solve' }, input));
    const normalized = intent.normalizedCommand as unknown as { rhinoOutput: { targetRef: string; target: TargetAddress } };
    assert.equal(normalized.rhinoOutput.targetRef, ref(rhino)); assert.deepEqual(normalized.rhinoOutput.target, rhino);
    f.setOutput();
    const refused = await f.runtime.host.admission.admit(context, intent);
    assert.ok(!refused.ok); assert.equal(refused.error.code, 'scope_forbidden');
    f.setOutput('edit');
    const admitted = value(await f.runtime.host.admission.admit(context, intent));
    const record = f.f.store.require<ExecutionRecord>('execution', admitted.executionId);
    assert.equal(record.submit.target.kind === 'host_selector' && record.submit.target.rhinoDocumentId, '00000000-0000-4000-8000-000000000003');
    assert.equal(record.toolDigest, intent.commandDigest);
    f.setOutput('reference');
    await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 0);
    f.setOutput('output');
    const dispatch = f.f.store.get<Record<string, unknown>>('dispatch_outbox', admitted.executionId)!;
    f.f.store.put('dispatch_outbox', admitted.executionId, { ...dispatch, claimUntil: 0 });
    await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 1);
  } finally { await f.close(); }
});

test('the Rhino binding is protected by command identity', async () => {
  const f = await ghFixture();
  try {
    f.setOutput('output');
    const intent = value(await f.runtime.host.admission.prepare(context, { taskId: 'task', callId: 'solve' }, {
      targetRef: ref(gh), call: { kind: 'operation', name: 'gh_run_solution', version: '1', expectedGeneration: 1 },
    }));
    const forged = structuredClone(intent);
    (forged.normalizedCommand as unknown as { rhinoOutput: { targetRef: string } }).rhinoOutput.targetRef = 'foreign';
    const result = await f.runtime.host.admission.admit(context, forged);
    assert.ok(!result.ok); assert.equal(result.error.code, 'identity_conflict');
    assert.equal(f.f.store.all('execution').length, 0);
  } finally { await f.close(); }
});

test('Rhino display names and observed generations do not change a prepared command identity', async () => {
  const f = await ghFixture();
  try {
    f.setOutput('output');
    const input: ExecuteInput = { targetRef: ref(gh), call: { kind: 'operation', name: 'gh_run_solution', version: '1', expectedGeneration: 1 } };
    const identity = { taskId: 'task', callId: 'stable-output' };
    const before = value(await f.runtime.host.admission.prepare(context, identity, input));
    f.discovery.targets.targets[1]!.target = { ...rhino, displayName: 'Renamed Rhino', targetGeneration: 2 } as TargetAddress;
    const after = value(await f.runtime.host.admission.prepare(context, identity, input));
    assert.equal(before.commandDigest, after.commandDigest);
    assert.equal(value(await f.runtime.host.admission.admit(context, before)).status, 'admitted');
    assert.equal(value(await f.runtime.host.admission.admit(context, before)).status, 'existing');
    assert.equal(f.f.store.all('execution').length, 1);
  } finally { await f.close(); }
});

test('a read-only Rhino operation dispatches when the device-level catalog was replaced by an untargeted discovery', async () => {
  const f = await fixture();
  // An untargeted discovery stores only the Router's own operations; the host catalog lives per instance.
  const routerOnly = { ...resolved.catalog, hostStatus: 'Unknown' as const, codeLanes: [], operations: [] };
  const targets = { deviceId: 'device', completeness: 'complete' as const, observedAt: null,
    targets: [{ target: rhino, availability: 'Ready' as const, displayName: '', observation: { state: 'available' as const, observedAt: null } }] };
  const sent: ExecutionRecord[] = [];
  const observed = [{ targetRef: ref(rhino), incarnation: targetIncarnation(rhino), generation: 1, deviceId: 'device', host: 'Rhino',
    documentId: rhino.kind === 'host_selector' ? rhino.documentId : '', displayName: '', profileKey: 'profile' }];
  const sessions = {
    store: f.store, auth: f.auth, artifacts: {}, conversationRecord: () => ({ summary: { projectId: 'project' } }),
    getWorkingSet: () => ({ conversationId: context.conversationId, revision: 0, routingMode: 'auto', updatedAt: new Date(0).toISOString(),
      entries: [{ entryId: 'rhino', target: rhino, role: 'reference', label: 'Rhino' }] }),
    getExecutionResult: (_actor: unknown, id: string) => ({ snapshot: f.store.get<ExecutionRecord>('execution', id)!.snapshot, report: null, sourceEvidence: 'unresolved' }),
    devices: { observed: (_device: string, target?: TargetAddress): DiscoveryResult => ({ targets, capabilities: target ? resolved.catalog : routerOnly }),
      submit(record: ExecutionRecord) { sent.push(record); record.sent = true; f.store.put('execution', record.submit.executionId, record); }, control() {} },
  };
  f.store.put('run', 'run', { principalId: 'principal', projectId: 'project', run: { runId: 'run', conversationId: context.conversationId } });
  const runtime = createSessionHostServices({ sessions: sessions as never, snapshot: {
    observedTargets: async () => success(observed), checkTarget: async () => success(observed[0]!),
  } as never, durable: f.bridge, pairId: 'pair', actor: () => actor, tenantOfProject: () => 'tenant',
    runForTask: () => 'run', code: async () => 'return;', approvalMode: () => 'ask', createdTarget: () => false,
    scopeDecisionAuthorized: () => false, interactions: { delivery: { complete: async () => { throw new Error('Unexpected delivery in host fixture'); } } } as never, deliverReceipt: async () => {}, onError: error => { throw error; },
  });
  try {
    await runtime.start();
    const input = { targetRef: ref(rhino), call: { kind: 'operation', name: 'read', version: '1' } } as ExecuteInput;
    const intent = value(await runtime.host.admission.prepare(context, { taskId: 'task', callId: 'read' }, input));
    value(await runtime.host.admission.admit(context, intent));
    await runtime.outboxes.drain();
    assert.equal(sent.length, 1);
  } finally { await runtime.close(); await f.close(); }
});

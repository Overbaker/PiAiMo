// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { narrowOperationJustifications, operationRequiresInstanceAuthority } from '../src/host/affected-targets.js';
import test from 'node:test';
import type { ConversationWorkingSet, DiscoveryResult, OperationCapability, TargetAddress } from '@aimo/contracts';
import type { ExecuteInput, HostResult } from '@aimo/host-api';
import { createSessionHostServices } from '../src/host/session-services.js';
import { success } from '../src/host/conversation-gate.js';
import { targetIncarnation, targetReference } from '../src/host/target-refs.js';
import type { ExecutionRecord } from '../src/records.js';
import type { SaveDestination } from '../src/host/save-destinations.js';
import type { OutboxDependencies } from '../src/host/outbox-worker.js';
import { RouterAdapter } from '../../connector/src/router.js';
import { randomUUID } from 'node:crypto';
import { context, fixture, actor, resolved } from './host-l0-fixture.js';

const value = <T>(result: HostResult<T>): T => { assert.ok(result.ok, result.ok ? '' : result.error.message); return result.value; };
const gh: TargetAddress = { kind: 'host_selector', deviceId: 'device', hostInstanceId: '00000000-0000-4000-8000-000000000001', targetKind: 'Grasshopper', scope: 'GhDocument', documentId: '00000000-0000-4000-8000-000000000002' };
const rhino: TargetAddress = { kind: 'host_selector', deviceId: 'device', hostInstanceId: '00000000-0000-4000-8000-000000000001', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '00000000-0000-4000-8000-000000000003' };
const secondary: TargetAddress = { ...gh, documentId: '00000000-0000-4000-8000-000000000005', targetGeneration: 1 } as TargetAddress;
const ref = (target: TargetAddress) => targetReference(target.deviceId, targetIncarnation(target));

async function authorityFixture(component = false) {
  const target: TargetAddress = component ? { ...gh, scope: 'GhComponent', componentId: '00000000-0000-4000-8000-000000000004' } as TargetAddress : gh;
  const f = await fixture();
  const observed = [target, rhino, secondary].map(target => ({ targetRef: ref(target), incarnation: targetIncarnation(target), generation: 1,
    deviceId: 'device', host: 'Rhino', documentId: target.kind === 'host_selector' ? target.documentId : '', displayName: '', profileKey: 'profile' }));
  let entries: ConversationWorkingSet['entries'] = [{ entryId: 'gh', target, role: 'edit', label: 'GH' }];
  const catalog: DiscoveryResult['capabilities'] = { ...resolved.catalog, codeLanes: ['GhCode'], operations: ['gh_run_solution', 'gh_build_graph', 'gh_associate_rhino_document', 'gh_set_parameter_references', 'gh_close_document', 'gh_save_document', 'gh_get_document_info', 'synthetic_targets'].map(name => ({
    ...resolved.catalog.operations[1]!, name, version: ['gh_save_document', 'gh_associate_rhino_document'].includes(name) ? '1.1.0' : '1', source: 'host' as const, targetKind: 'Grasshopper' as const, scope: 'GhDocument' as const,
    parameterSchema: { type: 'object' as const },
  })) };
  const discovery: DiscoveryResult = { capabilities: catalog, targets: { deviceId: 'device', completeness: 'complete', observedAt: null,
    targets: [target, rhino, secondary].map(target => ({ target, availability: 'Ready', displayName: '', observation: { state: 'available', observedAt: null } })),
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
  return { f, runtime, sent, target, discovery, catalog, observed, setSecondary(role?: 'reference' | 'edit') {
    entries = entries.filter(entry => entry.entryId !== 'secondary');
    if (role) entries.push({ entryId: 'secondary', target: secondary, role, label: 'B' });
  }, setPrimary(role: 'reference' | 'edit') { entries[0]!.role = role;
  }, setDocument(target: TargetAddress, role: 'reference' | 'edit' | 'output') {
    entries.push({ entryId: ref(target), target, role, label: 'Extra document' });
  }, setOutput(role?: 'reference' | 'edit' | 'output') {
    entries = [...entries.filter(entry => entry.entryId !== 'rhino'), ...(role ? [{ entryId: 'rhino', target: rhino, role, label: 'Rhino' }] : [])];
  }, async close() { await runtime.close(); await f.close(); } };
}

const identity = { taskId: 'task', callId: 'authority' };
const command = (name: string, parameters?: Record<string, unknown>): ExecuteInput => ({ targetRef: ref(gh), call: {
  kind: 'operation', name, version: ['gh_save_document', 'gh_associate_rhino_document'].includes(name) ? '1.1.0' : '1', expectedGeneration: 1, ...(parameters ? { parameters } : {}),
} });
const forbidden = (result: HostResult<unknown>) => { assert.ok(!result.ok); assert.equal(result.error.code, 'scope_forbidden'); };
const noAllocation = (f: Awaited<ReturnType<typeof authorityFixture>>) => {
  assert.equal(f.f.store.all('execution').length, 0); assert.equal(f.f.store.all('dispatch_outbox').length, 0);
};

for (const changedDocument of [0, 1]) test(`persistent association binds both save destinations and refuses a changed ${changedDocument === 0 ? 'GH' : 'Rhino'} path`, async () => {
  const f = await authorityFixture();
  try {
    assert.equal(operationRequiresInstanceAuthority({ name: 'gh_associate_rhino_document', version: '1.1.0', mutability: 'mutating' }), true);
    f.setOutput('output');
    f.discovery.targets.targets[0]!.filePath = 'D:\\project\\definition.gh';
    f.discovery.targets.targets[1]!.filePath = 'D:\\project\\model.3dm';
    f.discovery.targets.targets[2]!.filePath = 'D:\\project\\definition.gh';
    const input = command('gh_associate_rhino_document', { Persist: true });
    forbidden(await f.runtime.host.admission.prepare(context, identity, input)); noAllocation(f);
    f.setSecondary('edit');
    const intent = value(await f.runtime.host.admission.prepare(context, identity, input));
    assert.deepEqual((intent.normalizedCommand as unknown as { saveDestinations: SaveDestination[] }).saveDestinations.map(destination => destination.path),
      ['d:/project/definition.gh', 'd:/project/model.3dm']);
    value(await f.runtime.host.admission.admit(context, intent));
    f.discovery.targets.targets[changedDocument]!.filePath = changedDocument === 0 ? 'D:\\project\\changed.gh' : 'D:\\project\\changed.3dm';
    await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 0);
  } finally { await f.close(); }
});

test('scope reduced after async dispatch authorization is checked synchronously before submission', async () => {
  const f = await authorityFixture();
  try {
    f.setOutput('output'); f.setSecondary('edit');
    const intent = value(await f.runtime.host.admission.prepare(context, identity, command('gh_run_solution')));
    value(await f.runtime.host.admission.admit(context, intent));
    const dependencies = (f.runtime.outboxes as unknown as { dependencies: OutboxDependencies }).dependencies;
    const authorize = dependencies.authorizeDispatch.bind(dependencies);
    dependencies.authorizeDispatch = async record => {
      const allowed = await authorize(record);
      if (allowed) queueMicrotask(() => f.setSecondary('reference'));
      return allowed;
    };
    await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 0);
  } finally { await f.close(); }
});

for (const name of ['future_write', 'gh_prepare_preview', 'gh_open_document', 'gh_create_document', 'gh_close_document', 'undo', 'redo']) {
  test(`${name} defaults to whole-instance authority instead of narrowing by name`, async () => {
    const f = await authorityFixture();
    try {
      f.setOutput('output');
      if (!f.catalog.operations.some(operation => operation.name === name)) f.catalog.operations.push({ ...f.catalog.operations[0]!, name });
      f.discovery.targets.targets[2]!.displayName = 'Unscoped definition';
      const result = await f.runtime.host.admission.prepare(context, identity, command(name));
      forbidden(result); noAllocation(f);
      if (!result.ok) assert.match(result.error.message, /Unscoped definition/);
      f.setSecondary('edit');
      const intent = value(await f.runtime.host.admission.prepare(context, identity, command(name)));
      const effects = (intent.normalizedCommand as unknown as { affectedTargets: Array<{ targetRef: string; write: boolean }> }).affectedTargets;
      assert.deepEqual(effects.map(effect => effect.targetRef).sort(), [ref(gh), ref(rhino), ref(secondary)].sort());
      assert.ok(effects.every(effect => effect.write));
      value(await f.runtime.host.admission.admit(context, intent));
    } finally { await f.close(); }
  });
}

test('an unlisted read-only operation needs only reference scope and does not bind an associated output', async () => {
  const f = await authorityFixture();
  try {
    f.setPrimary('reference');
    f.catalog.operations.push({ ...f.catalog.operations[0]!, name: 'future_read', mutability: 'read_only' });
    f.discovery.targets.targets[0]!.target = { ...gh, rhinoDocumentId: (rhino as { documentId: string }).documentId } as TargetAddress;
    const intent = value(await f.runtime.host.admission.prepare(context, identity, { targetRef: ref(gh), call: { kind: 'operation', name: 'future_read', version: '1' } }));
    const effects = (intent.normalizedCommand as unknown as { affectedTargets: Array<{ targetRef: string; write: boolean }> }).affectedTargets;
    assert.deepEqual(effects.map(effect => [effect.targetRef, effect.write]), [[ref(gh), false]]);
    value(await f.runtime.host.admission.admit(context, intent));
    await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 1);
  } finally { await f.close(); }
});

for (const [name, version, kind, suffix, readOnly] of [
  ['gh_save_document', '1.1.0', 'Grasshopper', 'gh', false],
  ['gh_export_snapshot', '1.0.0', 'Grasshopper', 'gh', true],
  ['gh_save_document_as', '1.0.0', 'Grasshopper', 'gh', false],
  ['save_document', '1.1.0', 'Rhino', '3dm', false],
  ['save_document_as', '1.0.0', 'Rhino', '3dm', false],
  ['export_snapshot', '1.0.0', 'Rhino', '3dm', true],
] as const) test(`${name} managed output is digest-bound and reaches real Connector preparation in its supported form`, async () => {
  const f = await authorityFixture();
  try {
    f.setOutput('output'); f.setSecondary('edit');
    f.catalog.operations = f.catalog.operations.filter(operation => operation.name !== name);
    f.catalog.operations.push({ ...f.catalog.operations[0]!, name, version, targetKind: kind,
      scope: kind === 'Grasshopper' ? 'GhDocument' : 'RhinoDocument', mutability: readOnly ? 'read_only' : 'mutating',
      parameterSchema: { type: 'object', properties: { Path: { type: 'string' } }, required: ['Path'], additionalProperties: false }, fileParameterPointers: [] });
    const input: ExecuteInput = { targetRef: ref(kind === 'Grasshopper' ? gh : rhino), call: {
      kind: 'operation', name, version, expectedGeneration: 1, managedOutput: { name: `result.${suffix}` },
    } };
    const intent = value(await f.runtime.host.admission.prepare(context, identity, input));
    const changed = value(await f.runtime.host.admission.prepare(context, identity, { ...input,
      call: { ...input.call, managedOutput: { name: `another.${suffix}` } } } as ExecuteInput));
    assert.notEqual(changed.commandDigest, intent.commandDigest);
    const result = value(await f.runtime.host.admission.admit(context, intent));
    await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 1);
    const submit = f.f.store.require<ExecutionRecord>('execution', result.executionId).submit;
    assert.deepEqual(submit.managedOutput, { name: `result.${suffix}` });
    assert.equal(submit.operationOrCode.kind, 'operation');
    if (submit.operationOrCode.kind !== 'operation') throw new Error('Missing operation');
    assert.equal(submit.operationOrCode.parameters.Path, 'aimo-managed-output');
    assert.equal('managedOutput' in submit.operationOrCode, false);
    const allocations: string[] = [];
    const path = `D:\\managed\\result.${suffix}`;
    const adapter = new RouterAdapter('device', { status: async () => ({ State: 'Ready' }) } as never, {
      allocateOutput: (name: string) => { allocations.push(name); return path; },
    } as never);
    adapter.discover = async () => f.discovery;
    const prepared = await adapter.prepare(submit, randomUUID());
    assert.deepEqual(allocations, [`result.${suffix}`]);
    assert.equal(prepared.managedOutputPath, path);
    assert.equal((prepared.request.parameters as { Path: string }).Path, path);
  } finally { await f.close(); }
});

test('unsupported managed-output operations, filenames, paths and versions fail before allocation', async () => {
  const f = await authorityFixture();
  try {
    f.setOutput('output'); f.setSecondary('edit');
    for (const [name, version, output, parameters] of [
      ['gh_run_solution', '1', 'result.gh', {}],
      ['gh_save_document', '1.1.0', '../escape.gh', {}],
      ['gh_save_document', '1.1.0', 'result.3dm', {}],
      ['gh_save_document', '1.0.0', 'result.gh', {}],
      ['gh_save_document', '1.1.0', 'result.gh', { Path: 'D:\\unsafe.gh' }],
    ] as const) {
      const result = await f.runtime.host.admission.prepare(context, identity, { targetRef: ref(gh),
        call: { kind: 'operation', name, version, managedOutput: { name: output }, parameters, expectedGeneration: 1 } });
      assert.ok(!result.ok); assert.equal(result.error.code, 'schema_invalid'); noAllocation(f);
    }
  } finally { await f.close(); }
});

for (const lane of ['GhCode', 'CSharpCode']) test(`${lane} rejects incompatible document, host and router-local targets before allocation`, async () => {
  const f = await authorityFixture();
  try {
    f.catalog.codeLanes = ['CSharpCode', 'GhCode'];
    const input: ExecuteInput = { targetRef: ref(gh), call: { kind: 'code', lane, source: 'return;', description: 'Code', expectedGeneration: 1 } };
    const result = await f.runtime.host.admission.prepare(context, identity, input);
    assert.ok(!result.ok); assert.equal(result.error.code, 'schema_invalid'); noAllocation(f);
  } finally { await f.close(); }
});

test('gh_set_parameter_references requires Rhino write authority before allocation and again at dispatch', async () => {
  const f = await authorityFixture();
  try {
    const input = command('gh_set_parameter_references', { InstanceId: '00000000-0000-4000-8000-000000000006', RhinoObjectIds: ['00000000-0000-4000-8000-000000000007'] });
    f.setSecondary('edit');
    forbidden(await f.runtime.host.admission.prepare(context, identity, input)); noAllocation(f);
    f.setOutput('reference'); forbidden(await f.runtime.host.admission.prepare(context, identity, input)); noAllocation(f);
    f.setOutput('output');
    const intent = value(await f.runtime.host.admission.prepare(context, identity, input));
    const effects = (intent.normalizedCommand as unknown as { affectedTargets: Array<{ targetRef: string; write: boolean }> }).affectedTargets;
    assert.ok(effects.some(effect => effect.targetRef === ref(rhino) && effect.write));
    const result = value(await f.runtime.host.admission.admit(context, intent));
    f.setOutput(); await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 0);
    f.setOutput('output');
    f.f.store.put('dispatch_outbox', result.executionId, { ...f.f.store.get<object>('dispatch_outbox', result.executionId), claimUntil: 0 });
    await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 1);
  } finally { await f.close(); }
});

test('gh_close_document authorizes its DocumentId independently of the named target', async () => {
  const f = await authorityFixture();
  try {
    const input = command('gh_close_document', { DocumentId: (secondary as { documentId: string }).documentId });
    forbidden(await f.runtime.host.admission.prepare(context, identity, input)); noAllocation(f);
    f.setOutput('output');
    forbidden(await f.runtime.host.admission.prepare(context, identity, input)); noAllocation(f);
    f.setSecondary('reference'); forbidden(await f.runtime.host.admission.prepare(context, identity, input)); noAllocation(f);
    f.setSecondary('edit');
    const intent = value(await f.runtime.host.admission.prepare(context, identity, input));
    assert.ok(JSON.stringify(intent.normalizedCommand).includes(ref(secondary)));
    f.setSecondary(); forbidden(await f.runtime.host.admission.admit(context, intent)); noAllocation(f);
    f.setSecondary('edit');
    const result = value(await f.runtime.host.admission.admit(context, intent));
    f.setSecondary(); await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 0);
    f.setSecondary('edit');
    f.f.store.put('dispatch_outbox', result.executionId, { ...f.f.store.get<object>('dispatch_outbox', result.executionId), claimUntil: 0 });
    await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 1);
  } finally { await f.close(); }
});

test('a secondary document incarnation is bound into command identity; a later generation does not block dispatch', async () => {
  const f = await authorityFixture();
  try {
    f.setOutput('output'); f.setSecondary('edit');
    const input = command('gh_close_document', { DocumentId: (secondary as { documentId: string }).documentId });
    const intent = value(await f.runtime.host.admission.prepare(context, identity, input));
    const forged = structuredClone(intent);
    const effects = (forged.normalizedCommand as unknown as { affectedTargets: Array<{ targetRef: string; incarnation: string }> }).affectedTargets;
    effects.find(effect => effect.targetRef === ref(secondary))!.incarnation = 'forged';
    const refused = await f.runtime.host.admission.admit(context, forged);
    assert.ok(!refused.ok); assert.equal(refused.error.code, 'identity_conflict'); noAllocation(f);
    const admitted = value(await f.runtime.host.admission.admit(context, intent));
    // A binding recorded before generations were archived still carries generationBasis; it must not block dispatch.
    const binding = f.f.store.get<{ affectedTargets: Array<Record<string, unknown>> }>('host_execution_target', admitted.executionId)!;
    f.f.store.put('host_execution_target', admitted.executionId, { ...binding, affectedTargets: binding.affectedTargets.map(effect => ({ ...effect, generationBasis: 1 })) });
    // Rhino runs one write per document at a time; a generation change of the bound document is not a new target.
    f.discovery.targets.targets[2]!.target = { ...secondary, targetGeneration: 2 } as TargetAddress;
    await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 1);
    assert.ok(f.f.store.get('execution', admitted.executionId));
  } finally { await f.close(); }
});

test('unobserved parameter documents are refused even if a scope entry remains', async () => {
  const f = await authorityFixture();
  try {
    f.setOutput('output'); f.setSecondary('edit');
    f.observed.splice(2, 1);
    forbidden(await f.runtime.host.admission.prepare(context, identity, command('gh_close_document', { DocumentId: (secondary as { documentId: string }).documentId })));
    noAllocation(f);
  } finally { await f.close(); }
});

test('file paths resolving to documents require authority on those documents', async () => {
  const f = await authorityFixture();
  try {
    f.setOutput('output');
    f.discovery.targets.targets[2]!.filePath = 'D:\\Project\\B.gh';
    const input = command('gh_save_document', { Path: 'd:/project/B.gh' });
    for (const path of ['d:/project/B.gh', 'D:\\Project\\nested\\..\\B.gh', '\\\\?\\D:\\Project\\B.gh']) {
      forbidden(await f.runtime.host.admission.prepare(context, identity, command('gh_save_document', { Path: path }))); noAllocation(f);
    }
    f.setSecondary('edit');
    value(await f.runtime.host.admission.prepare(context, identity, input));
    f.setSecondary();
    f.discovery.targets.targets[2]!.filePath = '\\\\server\\share\\B.gh';
    forbidden(await f.runtime.host.admission.prepare(context, identity, command('gh_save_document', { Path: '//SERVER/share/sub/../B.gh' }))); noAllocation(f);
  } finally { await f.close(); }
});

for (const name of ['gh_save_document', 'save_document']) for (const sequence of [false, true]) {
  test(`${name} ${sequence ? 'sequence' : 'operation'} binds implicit destinations and requires write scope on every matching document`, async () => {
    const f = await authorityFixture();
    try {
      f.setOutput('output');
      const source = name === 'save_document' ? rhino : gh;
      if (name === 'save_document') f.catalog.operations.push({ ...f.catalog.operations[0]!, name,
        targetKind: 'Rhino', scope: 'RhinoDocument' });
      f.catalog.operations.find(operation => operation.name === name)!.version = '1.1.0';
      const input = command(name, {});
      input.targetRef = ref(source);
      input.call = { ...input.call, version: '1.1.0' } as ExecuteInput['call'];
      if (sequence) input.call = { kind: 'sequence', steps: [{ kind: 'operation', name, version: '1.1.0', parameters: {} }], expectedGeneration: 1 };
      const observedSource = f.discovery.targets.targets.find(document => ref(document.target) === ref(source))!;
      observedSource.filePath = 'D:\\Project\\shared.gh';
      f.discovery.targets.targets[2]!.filePath = 'd:/PROJECT/nested/../shared.gh';
      forbidden(await f.runtime.host.admission.prepare(context, identity, input)); noAllocation(f);
      f.setSecondary('reference'); forbidden(await f.runtime.host.admission.prepare(context, identity, input)); noAllocation(f);
      f.setSecondary('edit');
      const intent = value(await f.runtime.host.admission.prepare(context, identity, input));
      const normalized = intent.normalizedCommand as unknown as { saveDestinations: SaveDestination[]; affectedTargets: Array<{ targetRef: string; write: boolean }> };
      assert.deepEqual(normalized.saveDestinations, [{ step: 0, path: 'd:/project/shared.gh', implicit: true }]);
      assert.ok(normalized.affectedTargets.some(effect => effect.targetRef === ref(secondary) && effect.write));
      value(await f.runtime.host.admission.admit(context, intent));
      await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 1);
    } finally { await f.close(); }
  });
}

for (const phase of ['before-admission', 'before-dispatch'] as const) test(`implicit save path changes ${phase} are refused even when the affected set stays the same`, async () => {
  const f = await authorityFixture();
  try {
    f.setOutput('output');
    f.discovery.targets.targets[0]!.filePath = 'D:\\Project\\original.gh';
    const input = command('gh_save_document', {});
    const intent = value(await f.runtime.host.admission.prepare(context, identity, input));
    if (phase === 'before-dispatch') value(await f.runtime.host.admission.admit(context, intent));
    f.discovery.targets.targets[0]!.filePath = 'D:\\Project\\changed.gh';
    const changed = value(await f.runtime.host.admission.prepare(context, identity, input));
    assert.notEqual(changed.commandDigest, intent.commandDigest);
    if (phase === 'before-admission') {
      const refused = await f.runtime.host.admission.admit(context, intent);
      assert.ok(!refused.ok); assert.equal(refused.error.code, 'identity_conflict'); noAllocation(f);
    } else {
      await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 0);
    }
  } finally { await f.close(); }
});

test('the reproduced implicit save path change to an out-of-scope backing file blocks dispatch', async () => {
  const f = await authorityFixture();
  try {
    f.setOutput('output');
    f.discovery.targets.targets[0]!.filePath = 'D:\\Project\\A.gh';
    f.discovery.targets.targets[2]!.filePath = 'D:\\Project\\B.gh';
    const intent = value(await f.runtime.host.admission.prepare(context, identity, command('gh_save_document', {})));
    value(await f.runtime.host.admission.admit(context, intent));
    f.discovery.targets.targets[0]!.filePath = 'd:/project/B.gh';
    await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 0);
  } finally { await f.close(); }
});

test('a path change during the Durable intent commit is refused synchronously before allocation', async () => {
  const f = await authorityFixture();
  try {
    f.setOutput('output');
    f.discovery.targets.targets[0]!.filePath = 'D:\\Project\\original.gh';
    const intent = value(await f.runtime.host.admission.prepare(context, identity, command('gh_save_document', {})));
    const commit = f.f.bridge.commitIntent.bind(f.f.bridge);
    f.f.bridge.commitIntent = async (...args) => {
      await commit(...args);
      f.discovery.targets.targets[0]!.filePath = 'D:\\Project\\changed.gh';
    };
    forbidden(await f.runtime.host.admission.admit(context, intent)); noAllocation(f);
  } finally { await f.close(); }
});

test('read-only snapshot export still needs write scope on its destination and binds it into the digest', async () => {
  const f = await authorityFixture();
  try {
    f.catalog.operations.push({ ...f.catalog.operations[0]!, name: 'gh_export_snapshot', mutability: 'read_only', fileParameterPointers: ['/Path'] });
    f.discovery.targets.targets[2]!.filePath = '\\\\server\\share\\B.gh';
    const input: ExecuteInput = { targetRef: ref(gh), call: { kind: 'operation', name: 'gh_export_snapshot', version: '1', parameters: { Path: '//SERVER/share/sub/../B.gh' } } };
    forbidden(await f.runtime.host.admission.prepare(context, identity, input)); noAllocation(f);
    f.setSecondary('reference'); forbidden(await f.runtime.host.admission.prepare(context, identity, input)); noAllocation(f);
    f.setOutput('output'); f.setSecondary('edit');
    const intent = value(await f.runtime.host.admission.prepare(context, identity, input));
    assert.deepEqual((intent.normalizedCommand as unknown as { saveDestinations: SaveDestination[] }).saveDestinations,
      [{ step: 0, path: '//server/share/b.gh', implicit: false }]);
    assert.ok((intent.normalizedCommand as unknown as { affectedTargets: Array<{ targetRef: string; write: boolean }> }).affectedTargets.some(effect => effect.targetRef === ref(secondary) && effect.write));
    value(await f.runtime.host.admission.admit(context, intent));
    await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 1);
  } finally { await f.close(); }
});

test('implicit saves without an observed backing path fail closed before allocation', async () => {
  const f = await authorityFixture();
  try {
    f.setOutput('output');
    for (const parameters of [undefined, {}, { Path: '' }, { Path: '  ' }]) {
      forbidden(await f.runtime.host.admission.prepare(context, identity, command('gh_save_document', parameters))); noAllocation(f);
    }
  } finally { await f.close(); }
});

test('unsupported code managedOutput is refused before intent or execution allocation', async () => {
  const f = await authorityFixture();
  try {
    f.setOutput('output');
    const input = { targetRef: ref(gh), call: { kind: 'code', lane: 'GhCode', description: 'Build', source: 'return;', expectedGeneration: 1, managedOutput: { name: 'result.gh' } } };
    const result = await f.runtime.host.admission.prepare(context, identity, input as ExecuteInput);
    assert.ok(!result.ok); assert.equal(result.error.code, 'schema_invalid'); noAllocation(f);
    assert.equal(f.f.store.all('execution_intent').length, 0);
  } finally { await f.close(); }
});

function opaqueCommand(f: Awaited<ReturnType<typeof authorityFixture>>, kind: 'CSharpCode' | 'GhCode' | 'python' | 'macro' | 'sequence'): ExecuteInput {
  const targetRef = ref(kind === 'GhCode' ? f.target : rhino);
  if (kind === 'CSharpCode' || kind === 'GhCode') {
    f.catalog.codeLanes = ['CSharpCode', 'GhCode'];
    return { targetRef, call: { kind: 'code', lane: kind, source: 'return;', description: 'Opaque code', expectedGeneration: 1 } };
  }
  const name = kind === 'python' ? 'execute_rhinoscript_python_code' : 'run_command';
  f.catalog.operations.push({ ...f.catalog.operations[0]!, name, targetKind: 'Rhino', scope: 'RhinoDocument' });
  if (kind === 'sequence') {
    f.catalog.operations.push({ ...f.catalog.operations[0]!, name: 'get_document_summary', targetKind: 'Rhino', scope: 'RhinoDocument', mutability: 'read_only' });
    return { targetRef, call: { kind: 'sequence', expectedGeneration: 1, steps: [
      { kind: 'operation', name: 'get_document_summary', version: '1', parameters: {} },
      { kind: 'operation', name, version: '1', parameters: { Command: '_Zoom _Extents' } },
    ] } };
  }
  return { targetRef, call: { kind: 'operation', name, version: '1', expectedGeneration: 1,
    parameters: kind === 'python' ? { Code: 'print(1)' } : { Command: '_Zoom _Extents' } } };
}

async function opaqueFixture(kind: string) {
  const f = await authorityFixture(kind === 'GhCode');
  if (kind === 'GhCode') {
    f.discovery.targets.targets.push({ target: gh, availability: 'Ready', displayName: 'Primary definition', observation: { state: 'available', observedAt: null } });
    f.observed.push({ ...f.observed[0]!, targetRef: ref(gh), incarnation: targetIncarnation(gh) });
    f.setDocument(gh, 'edit');
  }
  return f;
}

for (const kind of ['CSharpCode', 'GhCode', 'python', 'macro', 'sequence'] as const) {
  test(`${kind} requires write scope on every instance document and names missing documents`, async () => {
    const f = await opaqueFixture(kind);
    try {
      f.setOutput('output');
      f.discovery.targets.targets[2]!.displayName = 'Second definition';
      const input = opaqueCommand(f, kind);
      for (const role of [undefined, 'reference'] as const) {
        f.setSecondary(role);
        const refused = await f.runtime.host.admission.prepare(context, identity, input);
        forbidden(refused);
        if (!refused.ok) assert.match(refused.error.message, /Second definition.*scope change/);
        noAllocation(f);
      }
      f.setSecondary('edit');
      const intent = value(await f.runtime.host.admission.prepare(context, identity, input));
      const effects = (intent.normalizedCommand as unknown as { affectedTargets: Array<{ targetRef: string; write: boolean }> }).affectedTargets;
      assert.deepEqual(effects.map(effect => effect.targetRef).sort(), [...new Set([ref(f.target), ref(gh), ref(rhino), ref(secondary)])].sort());
      assert.ok(effects.every(effect => effect.write));
      const result = value(await f.runtime.host.admission.admit(context, intent));
      await f.runtime.outboxes.drain();
      assert.equal(f.sent.length, 1); assert.equal(f.sent[0]!.submit.executionId, result.executionId);
      assert.equal('managedOutput' in f.sent[0]!.submit, false);
    } finally { await f.close(); }
  });
}

for (const kind of ['GhCode', 'sequence'] as const) test(`${kind} dispatch refuses a newly opened instance document, even if it has write scope`, async () => {
  const f = await opaqueFixture(kind);
  try {
    f.setOutput('output'); f.setSecondary('edit');
    const input = opaqueCommand(f, kind);
    const intent = value(await f.runtime.host.admission.prepare(context, identity, input));
    const original = value(await f.runtime.host.admission.admit(context, intent));
    const opened: TargetAddress = { ...secondary, documentId: '00000000-0000-4000-8000-000000000009' } as TargetAddress;
    f.discovery.targets.targets.push({ target: opened, availability: 'Ready', displayName: 'New definition', observation: { state: 'available', observedAt: null } });
    f.observed.push({ ...f.observed[2]!, targetRef: ref(opened), incarnation: targetIncarnation(opened) });
    f.setDocument(opened, 'edit');
    await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 0);
    const next = value(await f.runtime.host.admission.prepare(context, { ...identity, callId: 'new-instance-set' }, input));
    assert.notEqual(next.commandDigest, intent.commandDigest);
    const admitted = value(await f.runtime.host.admission.admit(context, next));
    assert.notEqual(admitted.executionId, original.executionId);
    await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 1);
    assert.equal(f.sent[0]!.submit.executionId, admitted.executionId);
  } finally { await f.close(); }
});

test('opaque authority excludes documents on a different host instance or device', async () => {
  const f = await opaqueFixture('GhCode');
  try {
    f.setOutput('output'); f.setSecondary('edit');
    for (const target of [{ ...secondary, hostInstanceId: '00000000-0000-4000-8000-000000000009' }, { ...secondary, deviceId: 'foreign-device' }] as TargetAddress[]) {
      f.discovery.targets.targets.push({ target, availability: 'Ready', displayName: 'Foreign document', observation: { state: 'available', observedAt: null } });
    }
    const input = opaqueCommand(f, 'GhCode');
    const intent = value(await f.runtime.host.admission.prepare(context, identity, input));
    assert.equal((intent.normalizedCommand as unknown as { affectedTargets: unknown[] }).affectedTargets.length, 4);
    value(await f.runtime.host.admission.admit(context, intent));
    await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 1);
  } finally { await f.close(); }
});

test('GH operations that execute component bodies use whole-instance authority', async () => {
  const f = await authorityFixture();
  try {
    f.setOutput('output');
    for (const name of ['gh_run_solution', 'gh_build_graph', 'gh_set_parameter_references']) {
      const refused = await f.runtime.host.admission.prepare(context, identity, command(name));
      forbidden(refused); noAllocation(f);
    }
    for (const name of ['gh_run_solution', 'gh_set_parameter_value', 'gh_set_parameter_references', 'gh_add_component', 'gh_update_component',
      'gh_delete_component', 'gh_connect_components', 'gh_disconnect_components', 'gh_clear_canvas', 'gh_build_graph', 'gh_mutate_graph', 'gh_clear_graph']) {
      assert.equal(operationRequiresInstanceAuthority({ name, version: '1.1.0', mutability: 'mutating' }), true, name);
    }
    for (const name of ['gh_get_document_info', 'gh_get_wire_graph']) assert.equal(operationRequiresInstanceAuthority({ name, version: '1', mutability: 'read_only' }), false, name);
    assert.equal(operationRequiresInstanceAuthority({ name: 'gh_expire_solution', version: '1.1.0', mutability: 'mutating' }), true);
    assert.equal(operationRequiresInstanceAuthority({ name: 'gh_save_document', version: '1.1.0', mutability: 'mutating' }), false);
  } finally { await f.close(); }
});

for (const mutation of ['save-path', 'instance-document'] as const) test(`${mutation} changes after async dispatch authorization are checked immediately before Connector submit`, async () => {
  const f = await authorityFixture();
  try {
    f.setOutput('output'); f.setSecondary('edit');
    f.discovery.targets.targets[0]!.filePath = 'D:\\Project\\original.gh';
    const input = mutation === 'save-path' ? command('gh_save_document', {}) : opaqueCommand(f, 'macro');
    const intent = value(await f.runtime.host.admission.prepare(context, identity, input));
    value(await f.runtime.host.admission.admit(context, intent));
    const dependencies = (f.runtime.outboxes as unknown as { dependencies: OutboxDependencies }).dependencies;
    const authorize = dependencies.authorizeDispatch.bind(dependencies);
    dependencies.authorizeDispatch = async record => {
      const allowed = await authorize(record);
      if (allowed) queueMicrotask(() => {
        if (mutation === 'save-path') f.discovery.targets.targets[0]!.filePath = 'D:\\Project\\changed.gh';
        else f.discovery.targets.targets.push({ target: { ...secondary, documentId: '00000000-0000-4000-8000-000000000009' } as TargetAddress,
          availability: 'Ready', displayName: 'New definition', observation: { state: 'available', observedAt: null } });
      });
      return allowed;
    };
    await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 0);
  } finally { await f.close(); }
});

test('unclassified synthetic operations and unfamiliar identifier fields fail closed, including nested and omitted fields', async () => {
  const f = await authorityFixture();
  try {
    f.setOutput('output'); f.setSecondary('edit');
    forbidden(await f.runtime.host.admission.prepare(context, identity, command('synthetic_targets', { AlternateDocumentId: 'B' })));
    await fc.assert(fc.asyncProperty(fc.constantFrom('AlternateDocumentId', 'OtherTargetRef', 'TargetIdentifiers', 'GhDocumentIds', 'TargetGuid', 'DocumentHandle', 'TargetSelector', 'Document'), async field => {
      f.catalog.operations.find(operation => operation.name === 'gh_run_solution')!.parameterSchema = {
        type: 'object', properties: { Nested: { type: 'object', properties: { [field]: { type: 'string' } } } },
      };
      forbidden(await f.runtime.host.admission.prepare(context, identity, command('gh_run_solution')));
      forbidden(await f.runtime.host.admission.prepare(context, identity, command('gh_run_solution', { Nested: { [field]: 'B' } })));
      noAllocation(f);
    }), { seed: 95052, numRuns: 12 });
  } finally { await f.close(); }
});

test('gh_associate_rhino_document omitted parameters normalize identically to an empty object, also in sequences', async () => {
  const f = await authorityFixture();
  try {
    f.setOutput('output'); f.setSecondary('edit');
    for (const sequence of [false, true]) {
      const empty = command('gh_associate_rhino_document', {});
      const omitted = command('gh_associate_rhino_document');
      if (sequence) {
        empty.call = { kind: 'sequence', steps: [{ kind: 'operation', name: 'gh_associate_rhino_document', version: '1.1.0', parameters: {} }], expectedGeneration: 1 };
        omitted.call = { kind: 'sequence', steps: [{ kind: 'operation', name: 'gh_associate_rhino_document', version: '1.1.0' }], expectedGeneration: 1 };
      }
      const a = value(await f.runtime.host.admission.prepare(context, { ...identity, callId: String(sequence) }, omitted));
      const b = value(await f.runtime.host.admission.prepare(context, { ...identity, callId: String(sequence) }, empty));
      assert.equal(a.commandDigest, b.commandDigest);
      value(await f.runtime.host.admission.admit(context, a));
    }
  } finally { await f.close(); }
});

test('every catalog operation is read-only, justified and allowlisted, or defaults to whole-instance authority', () => {
  const root = join(import.meta.dirname, '../../..');
  const operations: Pick<OperationCapability, 'name' | 'version' | 'mutability'>[] = [];
  const scan = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) scan(path);
      else if (entry.name.endsWith('.cs')) {
        const source = readFileSync(path, 'utf8');
        for (const match of source.matchAll(/Add\s*<[^;{]+?>\s*\(\s*"([a-z][a-z0-9_]*)"\s*,\s*"([^"\s]+)"\s*,\s*OperationMutability\.(ReadOnly|Mutating)/g)) {
          operations.push({ name: match[1]!, version: match[2]!, mutability: match[3] === 'ReadOnly' ? 'read_only' : 'mutating' });
        }
      }
    }
  };
  for (const directory of ['AiMo.Rhino/Operations', 'AiMo.Grasshopper/Operations', 'AiMo.GhArchive']) scan(join(root, directory));
  const walk = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    if ('operations' in value && Array.isArray(value.operations)) for (const operation of value.operations) {
      if (typeof operation.name === 'string' && typeof operation.version === 'string') operations.push(operation);
    }
    for (const child of Object.values(value)) walk(child);
  };
  walk(JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures/discovery-69455bda.json'), 'utf8')));
  walk(JSON.parse(readFileSync(join(root, 'packages/contracts/protocol/fixtures.json'), 'utf8')));
  assert.ok(new Set(operations.map(operation => operation.name)).size >= 90);
  for (const operation of operations) {
    const justification = narrowOperationJustifications[`${operation.name}@${operation.version}`];
    assert.equal(operationRequiresInstanceAuthority(operation), operation.mutability !== 'read_only' && !justification);
  }
  for (const [key, justification] of Object.entries(narrowOperationJustifications)) {
    const cite = /^(.*\.cs):(\d+) /.exec(justification);
    assert.ok(cite, key);
    assert.ok(readFileSync(join(root, cite[1]!), 'utf8').split('\n')[Number(cite[2]) - 1]?.trim(), key);
    assert.ok(!/gh_prepare_preview|(?:open|close|new|create)_document|undo|redo|run_command|script|code/i.test(key), key);
  }
  assert.equal(operationRequiresInstanceAuthority({ name: 'future_unlisted_write', version: '1' }), true);
});


test('read-only GH operations stay usable without Rhino output, while unknown mutability requires it', async () => {
  const f = await authorityFixture();
  try {
    const operation = f.catalog.operations.find(operation => operation.name === 'gh_get_document_info')!;
    operation.mutability = 'read_only';
    const input: ExecuteInput = { targetRef: ref(gh), call: { kind: 'operation', name: operation.name, version: '1' } };
    const intent = value(await f.runtime.host.admission.prepare(context, identity, input));
    const result = value(await f.runtime.host.admission.admit(context, intent));
    await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 1); assert.equal(f.sent[0]!.submit.executionId, result.executionId);
    delete (operation as { mutability?: string }).mutability;
    forbidden(await f.runtime.host.admission.prepare(context, { ...identity, callId: 'unknown-effects' }, command(operation.name)));
  } finally { await f.close(); }
});

test('explicit Rhino/GH document references and target refs join the affected set with read roles', async () => {
  const f = await authorityFixture();
  try {
    const operation = f.catalog.operations.find(operation => operation.name === 'gh_get_document_info')!;
    operation.mutability = 'read_only';
    const input: ExecuteInput = { targetRef: ref(gh), call: { kind: 'operation', name: operation.name, version: '1', parameters: {
      RhinoDocumentId: (rhino as { documentId: string }).documentId, GhDocumentId: (secondary as { documentId: string }).documentId,
      targetRef: ref(secondary),
    } } };
    forbidden(await f.runtime.host.admission.prepare(context, identity, input)); noAllocation(f);
    f.setOutput('reference'); f.setSecondary('reference');
    const intent = value(await f.runtime.host.admission.prepare(context, identity, input));
    const affected = (intent.normalizedCommand as unknown as { affectedTargets: Array<{ targetRef: string; write: boolean }> }).affectedTargets;
    assert.deepEqual(affected.map(target => target.targetRef).sort(), [ref(gh), ref(rhino), ref(secondary)].sort());
    assert.ok(affected.every(target => !target.write));
    value(await f.runtime.host.admission.admit(context, intent));
    await f.runtime.outboxes.drain(); assert.equal(f.sent.length, 1);
  } finally { await f.close(); }
});

test('persistent association also authorizes backing-path collisions on another host instance of the same device', async () => {
  const f = await authorityFixture();
  try {
    f.setOutput('output'); f.setSecondary('edit');
    f.discovery.targets.targets[0]!.filePath = 'D:\\project\\definition.gh';
    f.discovery.targets.targets[1]!.filePath = 'D:\\project\\model.3dm';
    const other = { ...rhino, hostInstanceId: '00000000-0000-4000-8000-000000000009', documentId: '00000000-0000-4000-8000-000000000010' } as TargetAddress;
    f.discovery.targets.targets.push({ target: other, displayName: 'Other host document', filePath: 'd:/PROJECT/sub/../model.3dm', availability: 'Ready', observation: { state: 'available', observedAt: null } });
    f.observed.push({ targetRef: ref(other), incarnation: targetIncarnation(other), generation: 1, deviceId: 'device', host: 'Rhino', documentId: '00000000-0000-4000-8000-000000000010', displayName: 'Other host document', profileKey: 'profile' });
    const input = command('gh_associate_rhino_document', { Persist: true });
    forbidden(await f.runtime.host.admission.prepare(context, identity, input)); noAllocation(f);
    f.setDocument(other, 'edit');
    const intent = value(await f.runtime.host.admission.prepare(context, identity, input));
    const affected = (intent.normalizedCommand as unknown as { affectedTargets: AffectedTarget[] }).affectedTargets;
    assert.ok(affected.some(target => target.targetRef === ref(other) && target.write));
    value(await f.runtime.host.admission.admit(context, intent));
  } finally { await f.close(); }
});

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { TargetAddress } from '@aimo/contracts';
import type { CompleteInput, CompleteResult } from '@aimo/host-api';
import { HostDeliveryService, createSessionDeliverySource, type DeliveryExecution, type DeliverySource } from '../src/host/delivery-service.js';
import { targetIncarnation, targetReference } from '../src/host/target-refs.js';
import { context, interactionFixture, value } from './host-interaction-fixture.js';

const document: TargetAddress = { kind: 'host_selector', deviceId: 'device', hostInstanceId: '00000000-0000-4000-8000-000000000001', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '00000000-0000-4000-8000-000000000002', targetGeneration: 3 };
const other: TargetAddress = { ...document, documentId: '00000000-0000-4000-8000-000000000003' };
const ref = (target: TargetAddress) => targetReference(target.deviceId, targetIncarnation(target));
const path = 'D:\\Users\\designer\\model.3dm';
const input: CompleteInput = { summary: 'Model saved', deliverables: [{ kind: 'rhino_document', targetRef: ref(document) }] };

function fixture(options: { target?: TargetAddress; operation?: string; outcome?: 'succeeded' | 'failed'; saved?: string | undefined; cancelRequested?: boolean } = {}) {
  const save: DeliveryExecution = { executionId: 'save', complete: true, managedOutputs: [], target: options.target ?? document, operation: options.operation ?? 'save_document',
    receipt: { receiptId: 'receipt:save:3', outcome: options.outcome ?? 'succeeded', artifacts: [], report: {} }, ...(options.cancelRequested ? { cancelRequested: true } : {}) };
  const source: DeliverySource = { executions: async () => ({ ok: true, value: [save] }), artifact: async () => { throw new Error('No artifact is read for a local document'); },
    evidence: async () => undefined, savedPath: () => 'saved' in options ? options.saved : path };
  return source;
}

async function deliver(source: DeliverySource, request = input, atCommit?: () => void) {
  const f = interactionFixture();
  try {
    const commits: CompleteResult[] = [];
    let check: (() => void) | undefined;
    const service = new HostDeliveryService(f.authority, f.gate, source, guard => { check = guard; return undefined; });
    const result = await service.complete(context, request, async delivery => { atCommit?.(); check?.(); commits.push(delivery); });
    return { result, commits };
  } finally { f.close(); }
}

test('a Rhino document saved in place is delivered with its device path and no artifact', async () => {
  const { result, commits } = await deliver(fixture());
  assert.equal(value(result).status, 'delivered');
  assert.deepEqual(commits[0]!.localDocuments, [{ targetRef: ref(document), deviceId: 'device', documentId: document.kind === 'host_selector' ? document.documentId : '', path, receiptId: 'receipt:save:3' }]);
});

for (const [name, options] of [
  ['no save in this conversation', { operation: 'investigate_scene' }],
  ['a failed save', { outcome: 'failed' }],
  ['a save of another document', { target: other }],
  ['an unsaved or modified document', { saved: undefined }],
  ['a save whose cancellation was requested', { cancelRequested: true }],
] as const) test(`delivery refuses ${name}`, async () => {
  const { result, commits } = await deliver(fixture(options));
  assert.ok(!result.ok); assert.equal(result.error.code, 'evidence_missing'); assert.equal(commits.length, 0);
});

test('a Grasshopper deliverable is not satisfied by a Rhino save', async () => {
  const { result } = await deliver(fixture(), { summary: 'GH', deliverables: [{ kind: 'gh_document', targetRef: ref(document) }] });
  assert.ok(!result.ok); assert.equal(result.error.code, 'evidence_missing');
});

test('the same local document cannot be listed twice', async () => {
  const { result } = await deliver(fixture(), { summary: 'twice', deliverables: [input.deliverables[0]!, input.deliverables[0]!] });
  assert.ok(!result.ok); assert.equal(result.error.code, 'schema_invalid');
});

test('the session source reads the saved path from discovery and completes native managed outputs without an upload', async () => {
  const f = interactionFixture();
  try {
    let discovered: { filePath?: string; modified?: boolean } = { filePath: path, modified: false };
    f.store.put('execution', 'save', { submit: { executionId: 'save', projectId: context.projectId, conversationId: context.conversationId, target: document,
      operationOrCode: { kind: 'operation', name: 'save_document', version: '1.1.0', parameters: { Path: 'aimo-managed-output' } }, managedOutput: { name: 'Copy.3dm' } } });
    const source = createSessionDeliverySource({ store: f.store, authority: f.authority, actor: () => ({ kind: 'user', ...context, sessionId: '', csrfToken: '' }),
      sessions: { getExecutionResult: () => ({ snapshot: { revision: 2, dispatchState: 'terminal', outcome: 'succeeded', resultCompleteness: 'complete', artifactRefs: [] }, report: null }),
        devices: { observed: () => ({ targets: { deviceId: 'device', completeness: 'complete', observedAt: null, targets: [{ target: { ...document, targetGeneration: 4 }, availability: 'Ready', ...discovered }] } }) } } as never,
      artifacts: { authorize: () => { throw new Error('No artifact expected'); } } as never,
      artifactService: { authorize: async () => ({ ok: true, value: undefined }) },
    });
    const [save] = value(await source.executions(context));
    assert.equal(save!.operation, 'save_document'); assert.deepEqual(save!.managedOutputs, [{ artifactRef: undefined, complete: true }]);
    assert.equal(source.savedPath(context, document), path);
    discovered = { filePath: path, modified: true }; assert.equal(source.savedPath(context, document), undefined);
    discovered = { filePath: path }; assert.equal(source.savedPath(context, document), undefined);
  } finally { f.close(); }
});

test('a native snapshot export is a complete managed output only when its kept local path is reported', async () => {
  for (const localOutputPath of ['D:\\Users\\designer\\Documents\\AiMo\\Outputs\\Backup-0a1b2c3d.3dm', undefined]) {
    const f = interactionFixture();
    try {
      f.store.put('execution', 'snapshot', { submit: { executionId: 'snapshot', projectId: context.projectId, conversationId: context.conversationId, target: document,
        operationOrCode: { kind: 'operation', name: 'export_snapshot', version: '1.0.0', parameters: { Path: 'aimo-managed-output' } }, managedOutput: { name: 'Backup.3dm' } } });
      const report = { success: true, status: 'succeeded', code: '', summary: 'export_snapshot@1.0.0', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: document, warnings: [], ...(localOutputPath ? { localOutputPath } : {}) };
      const source = createSessionDeliverySource({ store: f.store, authority: f.authority, actor: () => ({ kind: 'user', ...context, sessionId: '', csrfToken: '' }),
        sessions: { getExecutionResult: () => ({ snapshot: { revision: 2, dispatchState: 'terminal', outcome: 'succeeded', resultCompleteness: 'complete', artifactRefs: [] }, report, sourceEvidence: 'router_response' }),
          devices: { observed: () => ({ targets: { deviceId: 'device', completeness: 'complete', observedAt: null, targets: [] } }) } } as never,
        artifacts: { authorize: () => { throw new Error('No artifact expected'); } } as never,
        artifactService: { authorize: async () => ({ ok: true, value: undefined }) },
      });
      assert.deepEqual(value(await source.executions(context))[0]!.managedOutputs, [{ artifactRef: undefined, complete: !!localOutputPath }]);
    } finally { f.close(); }
  }
});

test('a save addressed through a host handle proves the same document as its selector targetRef', async () => {
  const handle: TargetAddress = { kind: 'host_handle', deviceId: 'device', opaqueHandle: 'aimo:rhino/h=00000000/d=00000000/t=-/s=1', metadata: {
    hostInstanceId: '00000000-0000-4000-8000-000000000001', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '00000000-0000-4000-8000-000000000002', targetGeneration: 4 } } as TargetAddress;
  const { result } = await deliver(fixture({ target: handle }));
  assert.equal(value(result).status, 'delivered');
});

test('a document modified at the Durable commit is not delivered', async () => {
  let saved: string | undefined = path;
  const source = fixture(); source.savedPath = () => saved;
  await assert.rejects(deliver(source, input, () => { saved = undefined; }), /saved document changed/);
});

test('managed model outputs never borrow the source document path or replace an uploaded model', async () => {
  const cases = [
    { name: 'snapshot of a saved document without a reported path', operation: 'export_snapshot', report: {}, uploaded: false },
    { name: 'save-as whose older Connector uploaded the model, now revoked', operation: 'save_document', report: {}, uploaded: true },
  ];
  for (const item of cases) {
    const f = interactionFixture();
    try {
      const uploadedRef = { artifactId: 'legacy-model', version: 1 };
      if (item.uploaded) f.store.put('artifact', 'legacy-model:1', { name: 'Copy.3dm' });
      f.store.put('execution', 'output', { submit: { executionId: 'output', projectId: context.projectId, conversationId: context.conversationId, target: document,
        operationOrCode: { kind: 'operation', name: item.operation, version: '1.0.0', parameters: { Path: 'aimo-managed-output' } }, managedOutput: { name: 'Copy.3dm' } } });
      const report = { success: true, status: 'succeeded', code: '', summary: item.operation, compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: document, warnings: [], ...item.report };
      const source = createSessionDeliverySource({ store: f.store, authority: f.authority, actor: () => ({ kind: 'user', ...context, sessionId: '', csrfToken: '' }),
        sessions: { getExecutionResult: () => ({ snapshot: { revision: 2, dispatchState: 'terminal', outcome: 'succeeded', resultCompleteness: 'complete', artifactRefs: item.uploaded ? [uploadedRef] : [] }, report, sourceEvidence: 'router_response' }),
          devices: { observed: () => ({ targets: { deviceId: 'device', completeness: 'complete', observedAt: null, targets: [{ target: document, availability: 'Ready', filePath: path, modified: false }] } }) } } as never,
        artifacts: { authorize: () => { throw new Error('revoked'); } } as never,
        artifactService: { authorize: async () => ({ ok: true, value: undefined }) },
      });
      assert.equal(value(await source.executions(context))[0]!.managedOutputs[0]!.complete, false, item.name);
    } finally { f.close(); }
  }
});

function previewFixture(executions: DeliveryExecution[], options: { parentRead?: Record<string, string>; declared?: number } = {}) {
  const notes = new Map<string, string>();
  const source: DeliverySource = { executions: async () => ({ ok: true, value: executions }), evidence: async () => undefined, savedPath: () => path,
    artifact: async (_context, artifactRef) => ({ ok: true, value: { artifactRef, sourceExecutionId: artifactRef.artifactId.split('-')[0], complete: true, sha256: 'sha', size: 1,
      parentReadExecutionId: options.parentRead?.[artifactRef.artifactId] } }),
    ...(options.declared !== undefined ? { declaredCards: () => options.declared, shortfallNoticed: (_context, key) => notes.has(key), noteShortfall: (_context, key) => { notes.set(key, key); } } : {}) };
  return source;
}
const execution = (executionId: string, extra: Partial<DeliveryExecution> = {}, artifacts: string[] = []): DeliveryExecution => ({ executionId, complete: true, managedOutputs: [], target: document,
  receipt: { receiptId: `receipt:${executionId}:4`, outcome: 'succeeded', artifacts: artifacts.map(name => ({ artifactId: `${executionId}-${name}`, version: 1, readPath: `/aimo/artifacts/${executionId}-${name}/1/${name}` })), report: {} }, ...extra });
const saved = execution('save', { operation: 'save_document' });

test('a delivered document carries its newest read capture after the last write as the result card', async () => {
  const { result, commits } = await deliver(previewFixture([execution('model'), execution('capture', {}, ['preview-0.png']), execution('inspect', { readOnly: true }),
    execution('retry', { operation: 'save_document', receipt: { receiptId: 'receipt:retry:2', outcome: 'failed', artifacts: [], report: {} } }), saved],
  { parentRead: { 'capture-preview-0.png': 'capture' } }));
  assert.equal(value(result).status, 'delivered');
  assert.deepEqual(commits[0]!.localDocuments![0]!.previewRef, { artifactId: 'capture-preview-0.png', version: 1 });
});

for (const [name, executions, parentRead] of [
  ['a write after the capture', [execution('capture', {}, ['preview-0.png']), execution('model'), saved], { 'capture-preview-0.png': 'capture' }],
  ['a capture the parent never read', [execution('capture', {}, ['preview-0.png']), saved], {}],
  ['a capture of another document', [execution('capture', { target: other }, ['preview-0.png']), saved], { 'capture-preview-0.png': 'capture' }],
  ['a non-image output', [execution('capture', {}, ['result.json']), saved], { 'capture-result.json': 'capture' }],
] as const) test(`a delivered document has no result card for ${name}`, async () => {
  const { result, commits } = await deliver(previewFixture([...executions], { parentRead }));
  assert.equal(value(result).status, 'delivered');
  assert.equal(commits[0]!.localDocuments![0]!.previewRef, undefined);
});

test('a capture is outdated by a write admitted through another target, and a capture before its own write is not a preview', async () => {
  for (const executions of [
    [execution('capture', {}, ['preview-0.png']), execution('gh', { target: other, writes: [ref(document)] }), saved],
    [execution('capture', { writesAfterRead: true }, ['preview-0.png']), saved],
  ]) {
    const { commits } = await deliver(previewFixture(executions, { parentRead: { 'capture-preview-0.png': 'capture' } }));
    assert.equal(commits[0]!.localDocuments![0]!.previewRef, undefined);
  }
});

test('a preview also listed as an image deliverable counts as one card against the declaration', async () => {
  const source = previewFixture([execution('capture', {}, ['preview-0.png']), saved], { declared: 2, parentRead: { 'capture-preview-0.png': 'capture' } });
  const { result } = await deliver(source, { summary: 'Model saved', deliverables: [input.deliverables[0]!, { kind: 'image', artifactRef: { artifactId: 'capture-preview-0.png', version: 1 } }] });
  assert.ok(!result.ok); assert.match(result.error.message, /shows 1\b/);
});

test('a card shortfall against the declaration is reported once and the repeated delivery is accepted', async () => {
  const source = previewFixture([execution('model'), saved], { declared: 1 });
  const first = await deliver(source);
  assert.ok(!first.result.ok); assert.equal(first.result.error.code, 'output_incomplete'); assert.match(first.result.error.message, /declared 1 result card\(s\) but the delivery shows 0/);
  assert.equal(first.commits.length, 0);
  assert.equal(value((await deliver(source)).result).status, 'delivered');
});

test('a declaration met by the document capture delivers without a shortfall notice', async () => {
  const source = previewFixture([execution('capture', {}, ['preview-0.png']), saved], { declared: 1, parentRead: { 'capture-preview-0.png': 'capture' } });
  assert.equal(value((await deliver(source)).result).status, 'delivered');
});

test('the session source marks fully read-only executions and reads the card declaration of the active run', async () => {
  const f = interactionFixture();
  try {
    const submit = (executionId: string, operationOrCode: unknown) => ({ submit: { executionId, projectId: context.projectId, conversationId: context.conversationId, target: document, operationOrCode } });
    f.store.put('execution', 'inspect', { ...submit('inspect', { kind: 'operation', name: 'investigate_scene', version: '1.1.0', parameters: {} }), readOnlySteps: [0] });
    f.store.put('execution', 'capture', { ...submit('capture', { kind: 'sequence', steps: [{ kind: 'operation', name: 'prepare_viewport' }, { kind: 'operation', name: 'capture_viewport' }] }), readOnlySteps: [1] });
    f.store.put('durable_active_run', context.conversationId, 'run');
    f.store.put('run_delivery_declaration', 'run', { deliverable: 'cards', expected: 2 });
    const source = createSessionDeliverySource({ store: f.store, authority: f.authority, actor: () => ({ kind: 'user', ...context, sessionId: '', csrfToken: '' }),
      sessions: { getExecutionResult: () => ({ snapshot: { revision: 2, dispatchState: 'terminal', outcome: 'succeeded', resultCompleteness: 'complete', artifactRefs: [] }, report: null }),
        devices: { observed: () => ({ targets: { deviceId: 'device', completeness: 'complete', observedAt: null, targets: [] } }) } } as never,
      artifacts: { authorize: () => { throw new Error('No artifact expected'); } } as never,
      artifactService: { authorize: async () => ({ ok: true, value: undefined }) },
    });
    f.store.put('execution', 'capture-then-write', { ...submit('capture-then-write', { kind: 'sequence', steps: [{ kind: 'operation', name: 'capture_viewport' }, { kind: 'operation', name: 'delete_objects' }] }), readOnlySteps: [0] });
    const handle = { kind: 'host_handle', deviceId: 'device', opaqueHandle: 'aimo:rhino/h=1', metadata: { hostInstanceId: '00000000-0000-4000-8000-000000000001', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '00000000-0000-4000-8000-000000000002', targetGeneration: 5 } };
    f.store.put('host_execution_target', 'capture-then-write', { affectedTargets: [{ targetRef: 'target:handle', target: handle, write: true }, { targetRef: 'target:other', write: true }, { targetRef: 'target:read', write: false }] });
    f.store.put('execution', 'capture-then-save', { ...submit('capture-then-save', { kind: 'sequence', steps: [{ kind: 'operation', name: 'capture_viewport' }, { kind: 'operation', name: 'save_document' }] }), readOnlySteps: [0] });
    f.store.put('execution', 'inspect-prepare-capture', { ...submit('inspect-prepare-capture', { kind: 'sequence', steps: [{ kind: 'operation', name: 'investigate_scene' }, { kind: 'operation', name: 'prepare_viewport' }, { kind: 'operation', name: 'capture_viewport' }] }), readOnlySteps: [0, 2] });
    f.store.put('execution', 'capture-write-capture', { ...submit('capture-write-capture', { kind: 'sequence', steps: [{ kind: 'operation', name: 'capture_viewport' }, { kind: 'operation', name: 'delete_objects' }, { kind: 'operation', name: 'capture_viewport' }] }), readOnlySteps: [0, 2] });
    assert.deepEqual(value(await source.executions(context)).map(item => [item.executionId, item.readOnly ?? false, item.writesAfterRead ?? false, item.writes ?? []]),
      [['inspect', true, false, []], ['capture', false, false, []], ['capture-then-write', false, true, [ref(document), 'target:other']], ['capture-then-save', false, false, []], ['inspect-prepare-capture', false, false, []],
        ['capture-write-capture', false, true, []]]);
    assert.equal(source.declaredCards!(context), 2);
    assert.equal(source.shortfallNoticed!(context, '0/2'), false);
    source.noteShortfall!(context, '0/2'); source.noteShortfall!(context, '1/2');
    assert.equal(source.shortfallNoticed!(context, '0/2'), true);
    assert.equal(source.shortfallNoticed!(context, '1/2'), true);
    assert.equal(source.shortfallNoticed!(context, '2/3'), false);
    f.store.put('run_delivery_declaration', 'run', { deliverable: 'text', expected: 1 });
    assert.equal(source.declaredCards!(context), undefined);
  } finally { f.close(); }
});

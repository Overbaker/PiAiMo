// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ArtifactRef, CapabilityCatalog, OperationCapability, OperationOrCode, TargetAddress } from '@aimo/contracts';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { Store, id, now } from '../src/store.js';
import { VisualWorkflow } from '../src/visual-workflow.js';
import { CAPTURE_VIEWPORT_VERSION, isTrustedViewPreparation } from '../src/visual-policy.js';

const target: TargetAddress = { kind: 'host_selector', deviceId: 'inspection-device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '22222222-2222-4222-8222-222222222222' };
const versionOf = (name: string) => name === 'capture_viewport' ? CAPTURE_VIEWPORT_VERSION : '1.0.0';
const op = (name: string, version = versionOf(name)): Extract<OperationOrCode, { kind: 'operation' }> => ({ kind: 'operation', name, version, parameters: {} });
const capability = (name: string, mutability: OperationCapability['mutability']): OperationCapability => ({ name, version: versionOf(name), source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', description: name, parameterSchema: { type: 'object', properties: {} }, fileParameterPointers: [], mutability });
const catalog: CapabilityCatalog = { deviceId: target.deviceId, catalogHash: 'sha256:' + 'a'.repeat(64), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', codeLanes: ['CSharpCode'], supportsHostContinuation: false,
  operations: [capability('prepare_viewport', 'mutating'), capability('capture_viewport', 'read_only'), capability('query_objects', 'read_only'), capability('delete_object', 'mutating')] };
const inspection: OperationOrCode = { kind: 'sequence', steps: [op('prepare_viewport'), op('capture_viewport')] };

test('inspection trust requires exact observed catalog identity and excludes code or geometry writes', () => {
  assert.equal(isTrustedViewPreparation(inspection, target, catalog), true);
  assert.equal(isTrustedViewPreparation({ kind: 'sequence', steps: [op('query_objects'), op('prepare_viewport'), op('capture_viewport')] }, target, catalog), true);
  const cases: { label: string; call?: OperationOrCode; target?: TargetAddress; catalog?: CapabilityCatalog }[] = [
    { label: 'unobserved operation', catalog: { ...catalog, operations: catalog.operations.filter(row => row.name !== 'capture_viewport') } },
    { label: 'unobserved catalog', catalog: { ...catalog, observedAt: null, completeness: 'unknown' } },
    { label: 'host not ready', catalog: { ...catalog, hostStatus: 'Unknown' } },
    { label: 'invalid observed timestamp', catalog: { ...catalog, observedAt: 'not-a-date' } },
    { label: 'another device catalog', catalog: { ...catalog, deviceId: 'another-device' } },
    { label: 'wrong target lane', target: { ...target, targetKind: 'Grasshopper', scope: 'GhDocument' } as TargetAddress },
    { label: 'wrong target scope', target: { ...target, scope: 'Host' } as TargetAddress },
    { label: 'wrong operation version', call: { kind: 'sequence', steps: [op('prepare_viewport', '2.0.0'), op('capture_viewport')] } },
    { label: 'mutating companion', call: { kind: 'sequence', steps: [op('prepare_viewport'), op('delete_object'), op('capture_viewport')] } },
    { label: 'code companion', call: { kind: 'sequence', steps: [op('prepare_viewport'), { kind: 'code', lane: 'CSharpCode', code: '// only a camera adjustment' } as never, op('capture_viewport')] } },
    { label: 'read-only alone has no preparation', call: { kind: 'sequence', steps: [op('capture_viewport')] } },
    { label: 'capture wrong version', call: { kind: 'sequence', steps: [op('prepare_viewport'), op('capture_viewport', '2.0.0')] } },
    { label: 'multiple captures', call: { kind: 'sequence', steps: [op('prepare_viewport'), op('capture_viewport'), op('capture_viewport')] } },
    { label: 'read after capture', call: { kind: 'sequence', steps: [op('prepare_viewport'), op('capture_viewport'), op('query_objects')] } },
    { label: 'capture before later preparation', call: { kind: 'sequence', steps: [op('capture_viewport'), op('prepare_viewport')] } },
  ];
  for (const row of cases) assert.equal(isTrustedViewPreparation(row.call ?? inspection, row.target ?? target, row.catalog ?? catalog), false, row.label);
  assert.equal(isTrustedViewPreparation(inspection), false, 'a sequence cannot inherit historical single-operation name-only trust');
});

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-inspection-sequence-')), store = new Store(directory, true);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const run = { projectId: 'project', run: { runId: id(), conversationId: id(), acceptedAt: now(), frozenInput: { intent: 'Build a shaded facade' }, frozenInputRefs: [] } } as unknown as RunRecord;
  store.put('run', run.run.runId, run); const visual = new VisualWorkflow(store);
  const execute = (call: OperationOrCode, viewPreparation: boolean) => {
    const execution = { visualChange: true, viewPreparation, submit: { executionId: id(), runId: run.run.runId, conversationId: run.run.conversationId, target, operationOrCode: call },
      snapshot: { outcome: 'succeeded', resultCompleteness: 'complete', artifactRefs: [] } } as unknown as ExecutionRecord;
    store.put('execution', execution.submit.executionId, execution);
    // Feed back the persisted record, as the real service does after execution completion.
    new VisualWorkflow(store).changed(run, store.require<ExecutionRecord>('execution', execution.submit.executionId));
    return execution;
  };
  const image = (execution: ExecutionRecord, attached = true): ArtifactRef => {
    const ref = { artifactId: id(), version: 1 };
    store.put('artifact', ref.artifactId + ':1', { ...ref, projectId: run.projectId, kind: 'image', mediaType: 'image/png', availability: 'available', sourceExecutionId: execution.submit.executionId });
    if (attached) { execution.snapshot.artifactRefs.push(ref); store.put('execution', execution.submit.executionId, execution); }
    return ref;
  };
  const declare = () => visual.declare(run, { action: 'declare', title: 'Facade', criteria: ['Shaded facade is fully visible'], referenceRefs: [] }, target);
  const review = (obligationId: string, previewRef: ArtifactRef) => visual.review(run, { action: 'review', obligationId, previewRef, observation: 'All facade panels are visible in the shaded view.', differences: [], decision: 'pass', visible: true, framed: true });
  return { store, run, visual, execute, image, declare, review };
}

test('trusted preparation sequence still requires a declared visual obligation', t => {
  const f = fixture(t);
  assert.equal(isTrustedViewPreparation(inspection, target, catalog), true);
  assert.throws(() => f.visual.requireDeclared(f.run, target, undefined, true), (error: any) => error.error.code === 'visual_declaration_required');
  f.declare(); assert.doesNotThrow(() => f.visual.requireDeclared(f.run, target, undefined, true));
});

test('persisted prepare-plus-capture execution can review its own delivered image, only after reading it', t => {
  const f = fixture(t), obligation = f.declare();
  const execution = f.execute(inspection, isTrustedViewPreparation(inspection, target, catalog));
  const preview = f.image(execution);
  assert.throws(() => f.visual.assertComplete(f.run));
  assert.throws(() => f.visual.requireDeclared(f.run, target), (error: any) => error.error.code === 'visual_observation_required', 'a geometry write cannot bypass reviewing the same-execution inspection image');
  assert.throws(() => f.review(obligation.obligationId, preview), (error: any) => error.error.code === 'visual_image_not_read');
  f.visual.read(f.run, preview, 'delivered-image');
  assert.equal(f.review(obligation.obligationId, preview).state, 'passed');
  assert.doesNotThrow(() => f.visual.assertComplete(f.run));
  assert.equal(f.store.require<ExecutionRecord>('execution', execution.submit.executionId).viewPreparation, true);
});

test('preparation alone or undelivered image cannot pass, and untrusted same-execution capture stays stale', t => {
  const f = fixture(t), obligation = f.declare();
  const prepared = f.execute(inspection, true);
  assert.throws(() => f.visual.assertComplete(f.run), (error: any) => error.error.code === 'visual_review_required');
  const absent = f.image(prepared, false); f.visual.read(f.run, absent, 'fabricated-read');
  assert.throws(() => f.review(obligation.obligationId, absent), (error: any) => error.error.code === 'visual_preview_invalid');
  const untrusted = f.execute({ kind: 'sequence', steps: [op('delete_object'), op('capture_viewport')] }, false);
  const picture = f.image(untrusted); f.visual.read(f.run, picture, 'untrusted-sequence-image');
  assert.throws(() => f.review(obligation.obligationId, picture), (error: any) => error.error.code === 'visual_preview_stale');
  assert.throws(() => f.visual.assertComplete(f.run));
});

test('changed uses persisted preparation classification without crediting it as a design correction', t => {
  const f = fixture(t), obligation = f.declare();
  const revise = (execution: ExecutionRecord) => {
    const preview = f.image(execution); f.visual.read(f.run, preview, id());
    f.visual.review(f.run, { action: 'review', obligationId: obligation.obligationId, previewRef: preview, observation: 'The shaded view is visible, but panels do not match.', differences: ['Panel proportions differ'], decision: 'revise', visible: true, framed: true, nextAction: 'Adjust panel proportions' });
  };
  revise(f.execute(inspection, true));
  const preparation = f.execute(inspection, true);
  assert.equal(f.visual.list(f.run)[0]!.corrections, 0, 'a persisted trusted inspection only repairs the view');
  revise(preparation);
  f.execute(inspection, false);
  assert.equal(f.visual.list(f.run)[0]!.corrections, 1, 'persisted false cannot be reinterpreted as trusted from operation names');
});

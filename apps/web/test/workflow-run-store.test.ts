// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasTaskArea, DesignWorkflowPartialRerunSubmit, DesignWorkflowRun, DesignWorkflowRunProjection, Run } from '@aimo/contracts/web';
import { ApiFailure } from '../src/api.js';
import { WorkflowRunStore, type WorkflowRunHost } from '../src/design-canvas/workflow-run-store.js';
import { pathKey, supersededOutputs } from '../src/design-canvas/workflow-run-model.js';
import { availability, evidence, node, projection, wfRun } from './workflow-run-fixtures.js';

const run = (runId: string, revision = 1): Run => ({ runId, phase: 'terminal', outcome: 'succeeded', revision } as unknown as Run);
const notFound = () => new ApiFailure(404, { code: 'not_found', category: 'validation', message: 'Unknown', retryPolicy: 'never', traceId: 't' });

/** A service double: r1 is a workflow run, plain is a chat run; rerun accepts r2 once per request identity. */
function harness(options: { rerun?: (body: DesignWorkflowPartialRerunSubmit, call: number) => Promise<unknown>; r1?: Partial<DesignWorkflowRun> } = {}) {
  const calls: Array<{ operation: string; id?: string; body?: unknown }> = [];
  const receipts = new Map<string, string>();
  let r2Stale = true, rerunCalls = 0;
  const r2Projection = (): DesignWorkflowRunProjection => projection('r2', [node('a', { artifacts: [evidence('out-a', 'r1')] }), node('b', { affected: true, stale: r2Stale, reasons: ['accepted_rerun'], evidenceState: r2Stale ? 'unverified' : 'verified_history', artifacts: r2Stale ? [] : [evidence('out-b2', 'r2')] })], { sourceWorkflowRunId: 'r1' });
  const state = { projectId: 'p', boardId: 'board', runs: [run('r1'), run('plain')], areas: [{ areaId: 'area', runRefs: ['r1', 'plain'], adoptedRefs: [], placements: [{ placementId: 't1', resourceRef: { kind: 'task', resourceId: 'r1' }, position: { x: 0, y: 0 }, width: 300, height: 200 }] } as unknown as CanvasTaskArea] };
  const edits: CanvasTaskArea[] = [];
  const host: WorkflowRunHost = {
    principalId: 'u', state,
    api: { request: async <T>(operation: string, request: { params?: Record<string, string>; body?: unknown } = {}): Promise<T> => {
      const id = request.params?.id; calls.push({ operation, ...(id ? { id } : {}), ...(request.body ? { body: structuredClone(request.body) } : {}) });
      const r = (value: unknown) => value as T;
      if (operation === 'getBoard') return r({ boardId: 'board', revision: 7 });
      if (operation === 'getDesignWorkflowRun') { if (id === 'plain') throw notFound(); return r(wfRun(id!, id === 'r2' ? '2026-09-24T02:00:00Z' : '2026-09-24T01:00:00Z', id === 'r1' ? options.r1 : undefined)); }
      if (operation === 'getDesignWorkflowRunAvailability') return r(availability(id!));
      if (operation === 'getDesignWorkflowRunProjection') return r(id === 'r2' ? r2Projection() : projection('r1', [node('a', { artifacts: [evidence('out-a', 'r1')] }), node('b', { artifacts: [evidence('out-b1', 'r1')] })]));
      if (operation === 'getDesignWorkflowRunControls') throw new ApiFailure(0, { code: 'network_unavailable', category: 'transport', message: 'x', retryPolicy: 'retry_same_request', traceId: 't' });
      if (operation === 'previewDesignWorkflowRerun') return r(projection('r1', [node('a'), node('b', { affected: true, stale: true, reasons: ['selected'] })], { mode: 'preview' }));
      if (operation === 'rerunDesignWorkflow') {
        const body = request.body as DesignWorkflowPartialRerunSubmit;
        if (options.rerun) await options.rerun(body, ++rerunCalls); else rerunCalls++;
        if (!receipts.has(body.clientRequestId)) receipts.set(body.clientRequestId, `r${receipts.size + 2}`);
        return r(wfRun(receipts.get(body.clientRequestId)!, '2026-09-24T02:00:00Z'));
      }
      throw new Error('unexpected ' + operation);
    } } as WorkflowRunHost['api'],
    edit: async (areaId, mutate) => { const index = state.areas.findIndex(value => value.areaId === areaId); state.areas[index] = mutate(structuredClone(state.areas[index]!)); edits.push(state.areas[index]!); },
    requestRunRefresh: () => undefined,
  };
  return { store: new WorkflowRunStore(host), host, calls, edits, state, receipts, verifyR2: () => { r2Stale = false; }, rerunCount: () => rerunCalls };
}
const count = (calls: Array<{ operation: string; id?: string }>, operation: string, id?: string) => calls.filter(value => value.operation === operation && (id === undefined || value.id === id)).length;

async function prepared(h: ReturnType<typeof harness>) {
  await h.store.sync(h.state.runs);
  h.store.open('r1'); await h.store.refresh();
  h.store.toggle(pathKey(['b']));
  await h.store.preview();
  assert.deepEqual(h.store.rerunBlockers(), []);
}

test('only workflow runs are read, once per run revision, and a failed read keeps earlier facts', async () => {
  const h = harness();
  await h.store.sync(h.state.runs); await h.store.sync(h.state.runs);
  assert.equal(count(h.calls, 'getDesignWorkflowRun', 'plain'), 1, 'a chat run is classified once');
  assert.equal(count(h.calls, 'getDesignWorkflowRunProjection', 'r1'), 1, 'unchanged runs are not re-read');
  assert.ok(h.store.state.facts.r1?.projection && !h.store.state.facts.plain);
  assert.match(h.store.state.facts.r1!.readError!, /network_unavailable|连接|不可读取|服务拒绝/);
  await h.store.sync([run('r1', 2), run('plain', 2)]);
  assert.equal(count(h.calls, 'getDesignWorkflowRunProjection', 'r1'), 2, 'a new run revision re-reads the workflow facts');
  assert.equal(count(h.calls, 'getDesignWorkflowRun', 'plain'), 1);
});

test('a partial rerun is accepted once: concurrent submits join, the new run joins the area once', async () => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const h = harness({ rerun: async () => { await gate; } });
  await prepared(h);
  const first = h.store.rerun(), second = h.store.rerun();
  h.store.close(); h.store.open('r1'); h.store.toggle(pathKey(['b']));
  const third = h.store.rerun();
  assert.equal(h.store.isSubmitting('r1'), true);
  release();
  const [a, b, c] = await Promise.all([first, second, third]);
  assert.equal(h.rerunCount(), 1, 'one admission request for the source and selection');
  assert.equal(a?.workflowRunId, 'r2'); assert.equal(b, a); assert.equal(c, a);
  const body = h.calls.find(value => value.operation === 'rerunDesignWorkflow')!.body as DesignWorkflowPartialRerunSubmit;
  assert.deepEqual({ ...body, clientRequestId: 'x' }, { sourceWorkflowRunId: 'r1', snapshotId: 'snap-1', bindingId: 'binding-1', boardId: 'board', expectedBoardRevision: 7, clientRequestId: 'x', fromInstancePaths: [['b']] });
  const area = h.state.areas[0]!;
  assert.deepEqual(area.runRefs, ['r1', 'plain', 'r2']);
  assert.equal(area.placements.filter(value => value.resourceRef.kind === 'task' && value.resourceRef.resourceId === 'r2').length, 1);
  // The source now has a successor and is no longer offered as a rerun source.
  assert.equal(h.store.view('r1')!.rerun.allowed, false);
});

test('an uncertain rerun response is retried with the same request identity', async () => {
  const h = harness({ rerun: async (_body, call) => { if (call === 1) throw new ApiFailure(0, { code: 'network_unavailable', category: 'transport', message: '中断', retryPolicy: 'retry_same_request', traceId: 't' }); } });
  await prepared(h);
  assert.equal(await h.store.rerun(), undefined);
  assert.match(h.store.state.panel!.message!, /不会重复受理/);
  const accepted = await h.store.rerun();
  assert.equal(accepted?.workflowRunId, 'r2');
  const ids = h.calls.filter(value => value.operation === 'rerunDesignWorkflow').map(value => (value.body as DesignWorkflowPartialRerunSubmit).clientRequestId);
  assert.equal(ids.length, 2); assert.equal(ids[0], ids[1]);
  assert.equal(h.receipts.size, 1, 'the service accepted one rerun');
});

test('a rerun accepted before its response was lost joins the area once, even if another page attached it', async () => {
  const h = harness({ rerun: async (body, call) => { if (call === 1) { h.receipts.set(body.clientRequestId, 'r2'); throw new ApiFailure(0, { code: 'network_unavailable', category: 'transport', message: '中断', retryPolicy: 'retry_same_request', traceId: 't' }); } } });
  await prepared(h);
  assert.equal(await h.store.rerun(), undefined);
  // Another page of the same user already attached the accepted run to the area.
  h.state.areas[0] = { ...h.state.areas[0]!, runRefs: [...h.state.areas[0]!.runRefs, 'r2'] };
  assert.equal((await h.store.rerun())?.workflowRunId, 'r2');
  assert.equal(h.receipts.size, 1);
  assert.deepEqual(h.state.areas[0]!.runRefs, ['r1', 'plain', 'r2']);
});

test('stale state after a rerun comes from the new run projection and clears when the service verifies it', async () => {
  const h = harness();
  await prepared(h);
  await h.store.rerun();
  h.state.runs.push(run('r2'));
  await h.store.refresh(['r1', 'r2']);
  assert.equal(h.store.view('r2')!.staleCount, 1);
  assert.equal(supersededOutputs(h.store.state.facts, h.state.areas[0]!.runRefs).get('out-b1@1')?.pending, true);
  assert.equal(h.store.view('r1')!.nodes.find(value => value.key === pathKey(['b']))!.supersededBy?.pending, true);
  h.verifyR2();
  await h.store.sync([run('r1'), run('r2', 2)]);
  assert.equal(h.store.view('r2')!.staleCount, 0);
  assert.equal(supersededOutputs(h.store.state.facts, h.state.areas[0]!.runRefs).get('out-b1@1')?.pending, false);
  // The new verified output is a variant next to the old one; adopting replaces the step's other variant only.
  h.state.areas[0]!.adoptedRefs = [{ artifactId: 'out-b1', version: 1 }, { artifactId: 'unrelated', version: 3 }];
  await h.store.adopt('r2', pathKey(['b']), { artifactId: 'out-b2', version: 1 });
  assert.deepEqual(h.state.areas[0]!.adoptedRefs, [{ artifactId: 'unrelated', version: 3 }, { artifactId: 'out-b2', version: 1 }]);
});

test('a rerun without a preview of the current selection is not submitted', async () => {
  const h = harness();
  await h.store.sync(h.state.runs);
  h.store.open('r1'); await h.store.refresh(); h.store.toggle(pathKey(['b']));
  assert.ok(h.store.rerunBlockers().includes('请先预览受影响的步骤'));
  assert.equal(await h.store.rerun(), undefined);
  assert.equal(h.rerunCount(), 0);
});

const height = { dataType: 'number', collection: 'single', schemaVersion: '1', unit: 'mm' } as const;
const withInputs = (): Partial<DesignWorkflowRun> => ({
  snapshot: { ...wfRun('r1', '2026-09-24T01:00:00Z').snapshot, publicPorts: [{ portId: 'height', title: '层高', direction: 'input', target: { nodeId: 'a', portId: 'height' }, schema: height, required: true }] },
  inputs: [{ portId: 'height', schema: height, value: 3000 }],
} as Partial<DesignWorkflowRun>);

test('a rerun sends the source run inputs explicitly; changed inputs make a parameter variant without selecting steps', async () => {
  const h = harness({ r1: withInputs() });
  await h.store.sync(h.state.runs);
  h.store.open('r1'); await h.store.refresh();
  const [field] = h.store.fields('r1');
  assert.equal(field!.initial, '3000', 'the source run value prefills the field');
  assert.deepEqual(h.store.rerunBlockers(), ['请选择要重跑的步骤，或修改流程输入']);
  h.store.toggle(pathKey(['b'])); await h.store.preview(); await h.store.rerun();
  const bodies = h.calls.filter(value => value.operation === 'rerunDesignWorkflow' || value.operation === 'previewDesignWorkflowRerun').map(value => value.body as DesignWorkflowPartialRerunSubmit);
  assert.deepEqual(bodies.map(value => value.inputs), [[{ portId: 'height', schema: height, value: 3000 }], [{ portId: 'height', schema: height, value: 3000 }]]);

  const variant = harness({ r1: withInputs() });
  await variant.store.sync(variant.state.runs);
  variant.store.open('r1'); await variant.store.refresh();
  variant.store.setValue('height', 'x');
  assert.ok(variant.store.rerunBlockers().includes('输入「层高」：请输入数字'));
  variant.store.setValue('height', '3200');
  assert.deepEqual(variant.store.rerunBlockers(), ['请先预览受影响的步骤']);
  await variant.store.preview();
  assert.deepEqual(variant.store.rerunBlockers(), []);
  variant.store.setValue('height', '3300');
  assert.deepEqual(variant.store.rerunBlockers(), ['请先预览受影响的步骤'], 'a preview is only valid for the inputs it was made with');
  await variant.store.preview(); await variant.store.rerun();
  const sent = variant.calls.filter(value => value.operation === 'rerunDesignWorkflow').map(value => value.body as DesignWorkflowPartialRerunSubmit);
  assert.equal(sent.length, 1); assert.deepEqual(sent[0]!.fromInstancePaths, []); assert.deepEqual(sent[0]!.inputs, [{ portId: 'height', schema: height, value: 3300 }]);
});

test('active Durable workflow projections refresh while the enclosing run revision is unchanged', async () => {
  const h = harness(), active = { ...run('r1'), phase: 'running' as const, outcome: null };
  await h.store.sync([active]); await h.store.sync([active]);
  assert.equal(count(h.calls, 'getDesignWorkflowRun', 'r1'), 1);
  assert.equal(count(h.calls, 'getDesignWorkflowRunProjection', 'r1'), 2);
  assert.equal(count(h.calls, 'getDesignWorkflowRunControls', 'r1'), 2);
});

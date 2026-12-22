// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasTaskArea, ConversationWorkingSet, DesignWorkflowNode, DesignWorkflowPartialRerunSubmit, DesignWorkflowRun, DesignWorkflowSnapshot, Run } from '@aimo/contracts/web';
import { ApiFailure } from '../src/api.js';
import { WorkflowRunStore, type WorkflowRunHost } from '../src/design-canvas/workflow-run-store.js';
import { pathKey } from '../src/design-canvas/workflow-run-model.js';
import { availability, node, projection, wfRun } from './workflow-run-fixtures.js';

/*
 * "Rerun with the edited definition" (canvas 6.5): the open run's workflow is re-frozen (saved draft or one published
 * version), its document roles are bound again, and the service compares the new snapshot with the source run.
 */
const role = { roleId: 'model', title: '编辑 Rhino 模型', targetKind: 'Rhino', scope: 'RhinoDocument', use: 'edit', requiredOperations: [] } as const;
const target = (documentId: string) => ({ kind: 'host_selector', deviceId: 'dev', hostInstanceId: '00000000-0000-4000-8000-000000000001', targetKind: 'Rhino', scope: 'RhinoDocument', documentId, targetGeneration: 1 });
const action = (id: string): DesignWorkflowNode => ({ instanceId: id, kind: 'action', title: `步骤 ${id.toUpperCase()}`, ports: [], documentRoleId: 'model' } as DesignWorkflowNode);
const height = { dataType: 'number', collection: 'single', schemaVersion: '1', unit: 'mm' } as const;
const port = (portId: string, schema: object) => ({ portId, title: portId === 'height' ? '层高' : '层数', direction: 'input', target: { nodeId: 'a', portId }, schema, required: true });
const edited = (snapshotId: string, patch: Partial<DesignWorkflowSnapshot> = {}): DesignWorkflowSnapshot => ({
  snapshotId, workflowId: 'wf', projectId: 'p', sourceRevision: 5, contentHash: 'sha256:e', title: '立面流程', frozenAt: '2026-09-25T00:00:00Z',
  nodes: ['a', 'b', 'c', 'd'].map(action), relations: [], documentRoles: [role],
  publicPorts: [port('height', height), port('floors', { dataType: 'integer', collection: 'single', schemaVersion: '1' })], ...patch,
} as unknown as DesignWorkflowSnapshot);
const scope = (entries: string[], revision = 4): ConversationWorkingSet => ({ conversationId: 'conv', revision, routingMode: 'auto', entries: entries.map(entryId => ({ entryId, provenance: 'user', role: 'edit', label: `模型 ${entryId}`, target: target(`00000000-0000-4000-8000-0000000000${entryId.slice(1).padStart(2, '0')}`) })) } as unknown as ConversationWorkingSet);
const failure = (status: number, code: string) => new ApiFailure(status, { code, category: status >= 500 ? 'transport' : 'conflict', message: code, retryPolicy: 'never', traceId: 't' });
const run = (runId: string): Run => ({ runId, phase: 'terminal', outcome: 'succeeded', revision: 1 } as unknown as Run);

function memoryStorage(t: TestContext): void {
  const values = new Map<string, string>(), descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } } });
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor); else delete (globalThis as { localStorage?: Storage }).localStorage; });
}

/** Source run r1 (snapshot snap-1, binding binding-1 with document e1) whose binding is no longer current. */
function harness(options: { rerun?: (body: DesignWorkflowPartialRerunSubmit, call: number) => Promise<void>; scope?: ConversationWorkingSet } = {}) {
  const calls: Array<{ operation: string; params?: Record<string, string>; body?: unknown }> = [];
  const receipts = new Map<string, string>(), bindings = new Map<string, string>(), freezes = new Map<string, string>();
  let rerunCalls = 0, draftRevision = 5;
  const source = wfRun('r1', '2026-09-24T01:00:00Z', {
    inputs: [{ portId: 'height', schema: height, value: 3600 }, { portId: 'floors', schema: { dataType: 'number', collection: 'single', schemaVersion: '1' }, value: 4 }],
    bindings: [{ roleId: 'model', target: target('00000000-0000-4000-8000-000000000001'), workingSetRevision: 3, instancePath: [], entryId: 'e1' }],
  } as Partial<DesignWorkflowRun>);
  const state = { projectId: 'p', boardId: 'board', runs: [run('r1')], areas: [{ areaId: 'area', runRefs: ['r1'], discussionRefs: ['conv'], adoptedRefs: [], placements: [{ placementId: 't1', resourceRef: { kind: 'task', resourceId: 'r1' }, position: { x: 0, y: 0 }, width: 300, height: 200 }] } as unknown as CanvasTaskArea] };
  const host: WorkflowRunHost = {
    principalId: 'u', state,
    api: { request: async <T>(operation: string, request: { params?: Record<string, string>; body?: unknown } = {}): Promise<T> => {
      calls.push({ operation, ...(request.params ? { params: request.params } : {}), ...(request.body ? { body: structuredClone(request.body) } : {}) });
      const r = (value: unknown) => value as T, id = request.params?.id, body = request.body as Record<string, unknown> | undefined;
      if (operation === 'getBoard') return r({ boardId: 'board', revision: 7 });
      if (operation === 'getDesignWorkflowRun') return r(id === 'r1' ? source : wfRun(id!, '2026-09-25T02:00:00Z'));
      if (operation === 'getDesignWorkflowRunAvailability') return r(availability(id!, {}, id === 'r1' ? ['binding_not_current'] : []));
      if (operation === 'getDesignWorkflowRunProjection') return r(projection(id!, [node('a'), node('b'), node('c')]));
      if (operation === 'getDesignWorkflowRunControls') throw failure(503, 'unavailable');
      if (operation === 'freezeDesignWorkflow' || operation === 'freezeDesignWorkflowVersion') {
        // The service replays one snapshot per request identity.
        const key = String(body!.clientRequestId);
        if (!freezes.has(key)) freezes.set(key, operation === 'freezeDesignWorkflow' ? `snap-draft-${draftRevision}` : `snap-v${request.params!.version}`);
        const snapshotId = freezes.get(key)!;
        return r(edited(snapshotId, operation === 'freezeDesignWorkflow' ? { sourceRevision: Number(body!.expectedRevision) } : { sourceVersion: Number(request.params!.version) }));
      }
      if (operation === 'getWorkingSet') return r(options.scope ?? scope(['e1', 'e2']));
      if (operation === 'freezeDesignWorkflowBindings') {
        const key = String(body!.clientRequestId);
        if (!bindings.has(key)) bindings.set(key, `binding-${bindings.size + 2}`);
        return r({ bindingId: bindings.get(key), snapshotId: id });
      }
      if (operation === 'previewDesignWorkflowRerun') return r(projection('r1', [node('a'), node('b'), node('c'), node('d', { affected: true, stale: true, reasons: ['definition_changed'] })], { mode: 'preview', snapshotId: (body as { snapshotId: string }).snapshotId, comparedSnapshotId: 'snap-1' }));
      if (operation === 'rerunDesignWorkflow') {
        const submitted = body as unknown as DesignWorkflowPartialRerunSubmit;
        await options.rerun?.(submitted, ++rerunCalls);
        if (!options.rerun) rerunCalls++;
        if (!receipts.has(submitted.clientRequestId)) receipts.set(submitted.clientRequestId, `r${receipts.size + 2}`);
        return r(wfRun(receipts.get(submitted.clientRequestId)!, '2026-09-25T02:00:00Z'));
      }
      throw new Error('unexpected ' + operation);
    } } as WorkflowRunHost['api'],
    edit: async (areaId, mutate) => { const index = state.areas.findIndex(value => value.areaId === areaId); state.areas[index] = mutate(structuredClone(state.areas[index]!)); },
    requestRunRefresh: () => undefined,
    workflow: async () => ({ workflow: { workflowId: 'wf', publishedVersions: [1, 2] }, draft: { revision: draftRevision } } as never),
    ensureDiscussion: async () => 'conv',
    threadOf: () => 'conv',
    acceptScope: () => undefined,
  };
  const store = new WorkflowRunStore(host);
  return { store, host, calls, state, receipts, count: (operation: string) => calls.filter(value => value.operation === operation).length, rerunCount: () => rerunCalls, editDraft: () => { draftRevision++; } };
}

async function opened(h: ReturnType<typeof harness>) {
  await h.store.sync(h.state.runs);
  h.store.open('r1'); await h.store.refresh(); await h.store.loadChoices('r1');
}

test('the source run limited only by its old binding reruns on the re-frozen draft with rebound documents', async t => {
  memoryStorage(t);
  const h = harness();
  await opened(h);
  assert.deepEqual(h.store.state.panel!.choices, { workflowId: 'wf', draftRevision: 5, versions: [2, 1] });
  assert.equal(h.store.gate(h.store.state.panel!).allowed, false, 'the source snapshot and binding cannot be rerun');
  assert.equal(h.count('freezeDesignWorkflow'), 0, 'opening the panel freezes nothing');

  await h.store.redefine('draft');
  const panel = h.store.state.panel!, redefine = panel.redefine!;
  assert.equal(redefine.phase, 'ready');
  assert.equal(redefine.snapshot!.snapshotId, 'snap-draft-5');
  assert.deepEqual(redefine.selections, { [JSON.stringify([[], 'model'])]: 'e1' }, 'the document the source bound stays chosen among several');
  assert.equal(h.store.gate(panel).allowed, true, 'a fresh binding resolves the binding limit');
  // Inputs: the same port with the same schema keeps the source value; a changed schema does not.
  const fields = h.store.fields('r1');
  assert.equal(fields.find(field => field.portId === 'height')!.initial, '3600');
  assert.equal(fields.find(field => field.portId === 'floors')!.initial, '');
  h.store.setValue('floors', '5');
  assert.deepEqual(h.store.rerunBlockers(), ['请先预览受影响的步骤'], 'no step selection is needed: the definition itself changed');

  await h.store.preview();
  assert.equal(h.store.state.panel!.preview!.snapshotId, 'snap-draft-5');
  assert.deepEqual(h.store.rerunBlockers(), []);
  const accepted = await h.store.rerun();
  assert.equal(accepted?.workflowRunId, 'r2');
  const previewBody = h.calls.find(value => value.operation === 'previewDesignWorkflowRerun')!.body as DesignWorkflowPartialRerunSubmit;
  const rerunBody = h.calls.find(value => value.operation === 'rerunDesignWorkflow')!.body as DesignWorkflowPartialRerunSubmit;
  assert.deepEqual({ ...rerunBody, clientRequestId: 'x' }, { sourceWorkflowRunId: 'r1', snapshotId: 'snap-draft-5', bindingId: 'binding-2', boardId: 'board', expectedBoardRevision: 7, clientRequestId: 'x', fromInstancePaths: [], inputs: [{ portId: 'height', schema: height, value: 3600 }, { portId: 'floors', schema: { dataType: 'integer', collection: 'single', schemaVersion: '1' }, value: 5 }] });
  assert.equal(previewBody.bindingId, 'binding-2', 'preview and rerun use one binding identity');
  const binds = h.calls.filter(value => value.operation === 'freezeDesignWorkflowBindings').map(value => value.body as { clientRequestId: string; selections: unknown });
  assert.equal(new Set(binds.map(value => value.clientRequestId)).size, 1);
  assert.deepEqual(binds[0]!.selections, [{ instancePath: [], roleId: 'model', entryId: 'e1' }]);
  assert.match(h.store.state.panel!.message!, /使用重新冻结的草稿/);
  assert.equal(h.store.state.panel!.redefine, undefined, 'the new run starts from its own definition');
  assert.deepEqual(h.state.areas[0]!.runRefs, ['r1', 'r2']);
});

test('a rerun on the edited definition is single-flight and an uncertain answer re-sends the same request, also after a reload', async t => {
  memoryStorage(t);
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const h = harness({ rerun: async (_body, call) => { if (call === 1) { await gate; throw failure(0, 'network_unavailable'); } } });
  await opened(h);
  await h.store.redefine('draft'); h.store.setValue('floors', '5'); await h.store.preview();
  const first = h.store.rerun(), second = h.store.rerun();
  assert.equal(h.store.isSubmitting('r1'), true);
  release();
  assert.equal(await first, undefined); assert.equal(await second, undefined, 'the second click joined the first');
  assert.match(h.store.state.panel!.message!, /不会重复受理/);
  assert.equal(h.rerunCount(), 1);

  // A reload: the draft is re-frozen (another identity, another snapshot) but the unconfirmed request is re-sent as it was.
  const again = new WorkflowRunStore(h.host);
  await again.sync(h.state.runs); again.open('r1'); await again.refresh();
  h.editDraft();
  await again.redefine('draft'); again.setValue('floors', '5'); await again.preview();
  assert.equal(again.state.panel!.redefine!.snapshot!.snapshotId, 'snap-draft-6');
  assert.equal((await again.rerun())?.workflowRunId, 'r2');
  const sent = h.calls.filter(value => value.operation === 'rerunDesignWorkflow').map(value => value.body as DesignWorkflowPartialRerunSubmit);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], sent[0], 'the retry is the exact unconfirmed request');
  assert.equal(h.receipts.size, 1, 'the service accepted one rerun');
});

test('a published version can be chosen; switching back restores the source definition, and roles block until chosen', async t => {
  memoryStorage(t);
  const h = harness({ scope: scope(['e7', 'e8']) });
  await opened(h);
  await h.store.redefine(1);
  const redefine = h.store.state.panel!.redefine!;
  assert.equal(redefine.snapshot!.sourceVersion, 1);
  assert.equal(h.calls.find(value => value.operation === 'freezeDesignWorkflowVersion')!.params!.version, '1');
  assert.deepEqual(redefine.selections, {}, 'the source document is no longer a candidate: nothing is guessed among two');
  assert.ok(h.store.rerunBlockers().includes('请为「编辑 Rhino 模型」选择一份文档。'));
  await h.store.preview();
  assert.equal(h.count('previewDesignWorkflowRerun'), 0, 'nothing is bound while a role has no document');
  h.store.selectRole(JSON.stringify([[], 'model']), 'e8'); h.store.setValue('floors', '2');
  await h.store.preview();
  assert.equal((h.calls.find(value => value.operation === 'freezeDesignWorkflowBindings')!.body as { selections: Array<{ entryId: string }> }).selections[0]!.entryId, 'e8');
  // Back to the source definition: the old binding limit applies again and the preview no longer counts.
  await h.store.redefine(undefined);
  assert.equal(h.store.state.panel!.redefine, undefined);
  assert.equal(h.store.gate(h.store.state.panel!).allowed, false);
  h.store.toggle(pathKey(['b']));
  assert.ok(h.store.rerunBlockers().includes('请先预览受影响的步骤'));
});

test('a refused freeze of the edited draft is shown and nothing is bound or submitted', async t => {
  memoryStorage(t);
  const h = harness();
  const request = h.host.api.request.bind(h.host.api);
  (h.host.api as { request: typeof request }).request = async (operation, options) => { if (operation === 'freezeDesignWorkflow') throw failure(409, 'workflow_stale'); return request(operation, options); };
  await opened(h);
  await h.store.redefine('draft');
  assert.equal(h.store.state.panel!.redefine!.phase, 'failed');
  assert.ok(h.store.state.panel!.redefine!.failure);
  await h.store.preview(); await h.store.rerun();
  assert.equal(h.count('freezeDesignWorkflowBindings'), 0);
  assert.equal(h.count('rerunDesignWorkflow'), 0);
});

// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasTaskArea, ConversationWorkingSet, DesignWorkflowNode, DesignWorkflowRunSubmit, DesignWorkflowSnapshot, DesignWorkflowVersion } from '@aimo/contracts/web';
import { ApiFailure } from '../src/api.js';
import { expandSnapshot, launchFields, launchIssues, locateFailure, parseLaunchInput, roleCandidates } from '../src/design-canvas/workflow-launch-model.js';
import { WorkflowLaunchStore, type WorkflowLaunchHost } from '../src/design-canvas/workflow-launch-store.js';

const failure = (status: number, code: string, message = code) => new ApiFailure(status, { code, category: status >= 500 ? 'transport' : 'conflict', message, retryPolicy: 'never', traceId: 't' });
const rhinoRole = { roleId: 'model', title: '编辑 Rhino 模型', targetKind: 'Rhino', scope: 'RhinoDocument', use: 'edit', requiredOperations: [] } as const;
const target = (documentId: string) => ({ kind: 'host_selector', deviceId: 'dev', hostInstanceId: '00000000-0000-4000-8000-000000000001', targetKind: 'Rhino', scope: 'RhinoDocument', documentId, targetGeneration: 1 });
const action = (id: string, patch: Partial<DesignWorkflowNode> = {}): DesignWorkflowNode => ({ instanceId: id, kind: 'action', title: `步骤 ${id.toUpperCase()}`, ports: [], ...patch });
const snapshotOf = (patch: Partial<DesignWorkflowSnapshot> = {}): DesignWorkflowSnapshot => ({
  snapshotId: 'snap-1', workflowId: 'wf', projectId: 'p', sourceRevision: 3, contentHash: 'sha256:x', title: '立面流程', frozenAt: '2026-09-24T00:00:00Z',
  nodes: [action('a', { documentRoleId: 'model' })], relations: [], documentRoles: [rhinoRole],
  publicPorts: [{ portId: 'height', title: '层高', direction: 'input', target: { nodeId: 'a', portId: 'height' }, schema: { dataType: 'number', collection: 'single', schemaVersion: '1', unit: 'mm' }, required: true }],
  ...patch,
} as DesignWorkflowSnapshot);
const scopeWith = (count: number): ConversationWorkingSet => ({ conversationId: 'conv', revision: 4, routingMode: 'auto', entries: Array.from({ length: count }, (_, index) => ({ entryId: `e${index}`, provenance: 'user', role: 'edit', label: `模型 ${index}`, target: target(`00000000-0000-4000-8000-00000000001${index}`) })) } as unknown as ConversationWorkingSet);

function memoryStorage(t: TestContext): Map<string, string> {
  const values = new Map<string, string>(), descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } } });
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor); else delete (globalThis as { localStorage?: Storage }).localStorage; });
  return values;
}

/** A service double: freeze → snapshot, bindings → binding-1, submit accepts one run per request identity. */
function harness(options: { snapshot?: DesignWorkflowSnapshot; scope?: ConversationWorkingSet; submit?: (body: DesignWorkflowRunSubmit, call: number) => Promise<void>; freeze?: () => void } = {}) {
  const calls: Array<{ operation: string; body?: unknown; params?: Record<string, string> }> = [];
  const receipts = new Map<string, string>();
  let submits = 0, boardRevision = 7;
  const state = { projectId: 'p', boardId: 'board', areas: [{ areaId: 'area', runRefs: [], discussionRefs: ['conv'], adoptedRefs: [], placements: [{ placementId: 'wf-card', resourceRef: { kind: 'workflow', resourceId: 'wf' }, position: { x: 100, y: 50 }, width: 340, height: 180 }, { placementId: 'wf-v2-card', resourceRef: { kind: 'workflow', resourceId: 'wf', version: 2 }, position: { x: 100, y: 600 }, width: 300, height: 180 }] } as unknown as CanvasTaskArea] };
  const host: WorkflowLaunchHost = {
    principalId: 'u', state,
    api: { request: async <T>(operation: string, request: { params?: Record<string, string>; body?: unknown } = {}): Promise<T> => {
      calls.push({ operation, ...(request.body ? { body: structuredClone(request.body) } : {}), ...(request.params ? { params: request.params } : {}) });
      const r = (value: unknown) => value as T;
      if (operation === 'freezeDesignWorkflow') { options.freeze?.(); return r(options.snapshot ?? snapshotOf()); }
      if (operation === 'freezeDesignWorkflowVersion') { options.freeze?.(); return r({ ...(options.snapshot ?? snapshotOf()), snapshotId: 'snap-v', sourceVersion: Number(request.params!.version) }); }
      if (operation === 'getWorkingSet') return r(options.scope ?? scopeWith(1));
      if (operation === 'freezeDesignWorkflowBindings') return r({ bindingId: 'binding-1', snapshotId: 'snap-1' });
      if (operation === 'getBoard') return r({ boardId: 'board', revision: boardRevision });
      if (operation === 'getDesignWorkflowVersion') return r({ title: '子流程', nodes: [action('x'), action('y', { documentRoleId: 'model' })], documentRoles: [rhinoRole] } as unknown as DesignWorkflowVersion);
      if (operation === 'submitDesignWorkflowRun') {
        const body = request.body as DesignWorkflowRunSubmit;
        await options.submit?.(body, ++submits);
        if (!receipts.has(body.clientRequestId)) receipts.set(body.clientRequestId, `run-${receipts.size + 1}`);
        return r({ workflowRunId: receipts.get(body.clientRequestId), runId: receipts.get(body.clientRequestId) });
      }
      throw new Error('unexpected ' + operation);
    } } as WorkflowLaunchHost['api'],
    workflow: async () => ({ workflow: { title: '立面流程' }, draft: { revision: 3, nodes: (options.snapshot ?? snapshotOf()).nodes, relations: [] } } as never),
    ensureDiscussion: async () => 'conv',
    acceptScope: () => undefined,
    edit: async (areaId, mutate) => { const index = state.areas.findIndex(value => value.areaId === areaId); state.areas[index] = mutate(structuredClone(state.areas[index]!)); },
    requestRunRefresh: () => undefined,
  };
  return { host, calls, state, receipts, store: new WorkflowLaunchStore(host), submits: () => submits, bumpBoard: () => { boardRevision++; } };
}
const bodies = (calls: Array<{ operation: string; body?: unknown }>) => calls.filter(value => value.operation === 'submitDesignWorkflowRun').map(value => value.body as DesignWorkflowRunSubmit);

test('expansion follows exact subworkflow versions: every scope role and each leaf keeps its instance path', async () => {
  const snapshot = snapshotOf({ nodes: [action('a', { documentRoleId: 'model' }), { instanceId: 'sub', kind: 'subworkflow', title: '子流程', ports: [], workflowRef: { workflowId: 'child', version: 2 } }] });
  const plan = await expandSnapshot(snapshot, async () => ({ title: '子流程', nodes: [action('x'), action('y', { documentRoleId: 'model' })], documentRoles: [rhinoRole] } as unknown as DesignWorkflowVersion));
  assert.deepEqual(plan.leaves.map(value => value.instancePath), [['a'], ['sub', 'x'], ['sub', 'y']]);
  assert.deepEqual(plan.roles.map(value => value.scopePath), [[], ['sub']], 'the root role and the subworkflow role are bound separately');
  const issues = launchIssues(plan);
  assert.equal(issues.length, 1);
  assert.deepEqual(issues[0]!.instancePath, ['sub', 'x'], 'the step without a document role is named by its exact nested path');
  assert.match(issues[0]!.text, /子流程 › 步骤 X/);
});

test('service refusals are located only on real instances of the frozen definition', () => {
  const nodes = [action('a'), action('b'), { instanceId: 'sub', kind: 'subworkflow', title: '子流程', ports: [] } as DesignWorkflowNode];
  const relations = [{ relationId: 'r1', kind: 'data_binding', source: { nodeId: 'a', portId: 'o' }, target: { nodeId: 'b', portId: 'i' } }] as never;
  const known = [{ instancePath: ['sub', 'x'] }, { instancePath: ['a'] }] as never;
  assert.deepEqual(locateFailure('Node b has an invalid title.', nodes, relations), [['b']]);
  assert.deepEqual(locateFailure('Relation r1 has incompatible typed ports.', nodes, relations), [['a'], ['b']]);
  assert.deepEqual(locateFailure('Input sub/x:height requires a value.', nodes, relations, known), [['sub', 'x']]);
  assert.deepEqual(locateFailure('Input sub/zz:height requires a value.', nodes, relations, known), [], 'an unknown nested path is not guessed');
  assert.deepEqual(locateFailure('b: parameter width must be positive', nodes, relations), [['b']]);
  assert.deepEqual(locateFailure('Input height does not match the exact public port schema.', nodes, relations), [], 'a port id is not an instance');
});

test('typed root inputs: instance values prefill, required and typed values are checked like the service', () => {
  const snapshot = snapshotOf({ nodes: [action('a', { parameters: { height: 3000 } })] });
  const [field] = launchFields(snapshot);
  assert.equal(field!.initial, '3000'); assert.equal(field!.kind, 'number');
  assert.deepEqual(parseLaunchInput(field!, ''), { error: '必填' });
  assert.deepEqual(parseLaunchInput(field!, 'x'), { error: '请输入数字' });
  assert.deepEqual(parseLaunchInput(field!, '3200'), { value: 3200 });
  const list = { ...field!, kind: 'json' as const, required: false, schema: { dataType: 'integer', collection: 'list', schemaVersion: '1' } as const };
  assert.deepEqual(parseLaunchInput(list, ''), {}, 'an empty optional input is omitted');
  assert.deepEqual(parseLaunchInput(list, '[1,2]'), { value: [1, 2] });
  assert.match(parseLaunchInput(list, '[1.5]').error!, /不符合端口类型/);
  assert.deepEqual(roleCandidates(rhinoRole, scopeWith(2)).map(value => value.entryId), ['e0', 'e1']);
  assert.deepEqual(roleCandidates({ ...rhinoRole, targetKind: 'Grasshopper', scope: 'GhDocument' }, scopeWith(2)), []);
});

test('freeze and run submits once: concurrent clicks join, the accepted run joins the area beside the workflow card', async t => {
  memoryStorage(t);
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const h = harness({ submit: async () => { await gate; } });
  await h.store.open('wf', 'area');
  assert.equal(h.store.state.panel?.phase, 'ready');
  assert.equal(h.store.state.panel?.values.height, '', 'no default: the required input stays empty');
  assert.deepEqual(h.store.blockers(), ['输入「层高」：必填']);
  h.store.setValue('height', '3200');
  assert.deepEqual(h.store.blockers(), []);
  const first = h.store.submit(), second = h.store.submit();
  assert.equal(h.store.isSubmitting('area', 'wf'), true);
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(h.submits(), 1, 'one admission request'); assert.equal(b, a);
  const [body] = bodies(h.calls);
  assert.deepEqual({ ...body!, clientRequestId: 'x' }, { snapshotId: 'snap-1', bindingId: 'binding-1', boardId: 'board', expectedBoardRevision: 7, clientRequestId: 'x', inputs: [{ portId: 'height', schema: { dataType: 'number', collection: 'single', schemaVersion: '1', unit: 'mm' }, value: 3200 }] });
  const binding = h.calls.find(value => value.operation === 'freezeDesignWorkflowBindings')!.body as { selections: unknown[]; expectedWorkingSetRevision: number };
  assert.deepEqual(binding.selections, [{ instancePath: [], roleId: 'model', entryId: 'e0' }]);
  assert.equal(binding.expectedWorkingSetRevision, 4);
  const area = h.state.areas[0]!;
  assert.deepEqual(area.runRefs, ['run-1']);
  const card = area.placements.find(value => value.resourceRef.kind === 'task');
  assert.deepEqual(card?.position, { x: 480, y: 50 }, 'the task card sits beside the workflow card');
  await h.store.attach('wf', 'area', 'run-1');
  assert.equal(h.state.areas[0]!.runRefs.length, 1, 'attaching is idempotent');
  assert.equal(h.store.state.panel?.phase, 'accepted');
  assert.equal(await h.store.submit(), undefined, 'an accepted panel does not submit again');
  assert.equal(h.submits(), 1);
});

test('an uncertain answer is retried with the same request identity, also after a reload; a definite refusal is not', async t => {
  memoryStorage(t);
  const h = harness({ submit: async (_body, call) => { if (call === 1) throw failure(503, 'service_unavailable'); } });
  await h.store.open('wf', 'area'); h.store.setValue('height', '3000');
  assert.equal(await h.store.submit(), undefined);
  assert.equal(h.store.state.panel?.unconfirmed, true);
  assert.match(h.store.state.panel!.message!, /再次提交会用同一请求核对/);
  // A new page (same account/project) finds the unconfirmed request and re-sends exactly it.
  const reloaded = new WorkflowLaunchStore(h.host);
  await reloaded.open('wf', 'area');
  assert.equal(reloaded.state.panel?.unconfirmed, true);
  assert.deepEqual(reloaded.blockers(), []);
  const accepted = await reloaded.submit();
  const sent = bodies(h.calls);
  assert.equal(sent.length, 2); assert.deepEqual(sent[1], sent[0], 'the retry is byte-for-byte the first request');
  assert.equal(accepted?.workflowRunId, 'run-1'); assert.equal(h.receipts.size, 1, 'one run accepted');
  assert.equal(h.calls.filter(value => value.operation === 'freezeDesignWorkflowBindings').length, 1, 'bindings are not frozen again for a retry');

  const refused = harness({ submit: async (_body, call) => { if (call === 1) throw failure(409, 'workflow_role_required', 'Every native action needs an exact frozen document-role binding.'); } });
  await refused.store.open('wf', 'area'); refused.store.setValue('height', '3000');
  await refused.store.submit();
  assert.equal(refused.store.state.panel?.unconfirmed, false);
  assert.equal(refused.store.state.panel?.failure?.code, 'workflow_role_required');
  await refused.store.submit();
  const [one, two] = bodies(refused.calls);
  assert.notEqual(one!.clientRequestId, two!.clientRequestId, 'nothing was accepted, so the next submit is a new request');
});

test('a board change before admission restarts once with a fresh identity against the current board', async t => {
  memoryStorage(t);
  const h = harness({ submit: async (_body, call) => { if (call === 1) { h.bumpBoard(); throw failure(409, 'board_revision_conflict'); } } });
  await h.store.open('wf', 'area'); h.store.setValue('height', '3000');
  const accepted = await h.store.submit();
  const [one, two] = bodies(h.calls);
  assert.equal(accepted?.workflowRunId, 'run-1');
  assert.notEqual(one!.clientRequestId, two!.clientRequestId);
  assert.equal(two!.expectedBoardRevision, 8);
  assert.deepEqual(h.state.areas[0]!.runRefs, ['run-1']);
});

test('nothing is submitted while a role has no or several documents, or a step lacks its role', async t => {
  memoryStorage(t);
  const none = harness({ scope: scopeWith(0) });
  await none.store.open('wf', 'area'); none.store.setValue('height', '1');
  assert.match(none.store.blockers()[0]!, /没有可用的已授权文档/);
  assert.equal(await none.store.submit(), undefined); assert.equal(none.submits(), 0);

  const two = harness({ scope: scopeWith(2) });
  await two.store.open('wf', 'area'); two.store.setValue('height', '1');
  assert.match(two.store.blockers()[0]!, /请为「编辑 Rhino 模型」选择一份文档/);
  two.store.select(JSON.stringify([[], 'model']), 'e1');
  assert.deepEqual(two.store.blockers(), []);
  await two.store.submit();
  assert.equal((two.calls.find(value => value.operation === 'freezeDesignWorkflowBindings')!.body as { selections: Array<{ entryId: string }> }).selections[0]!.entryId, 'e1');

  const unassigned = harness({ snapshot: snapshotOf({ nodes: [action('a')], publicPorts: [] }) });
  await unassigned.store.open('wf', 'area');
  assert.deepEqual(unassigned.store.state.panel?.issues.map(value => value.instancePath), [['a']]);
  assert.equal(await unassigned.store.submit(), undefined); assert.equal(unassigned.submits(), 0);
});

test('a refused freeze shows the refusal on the instance it names and submits nothing', async t => {
  memoryStorage(t);
  const h = harness({ snapshot: snapshotOf({ nodes: [action('a'), action('b')] }), freeze: () => { throw failure(400, 'workflow_parameters_invalid', 'b: parameter width must be positive'); } });
  await h.store.open('wf', 'area');
  assert.equal(h.store.state.panel?.phase, 'failed');
  assert.deepEqual(h.store.state.panel?.failure?.paths, [['b']]);
  assert.equal(h.store.state.panel?.failure?.text, '步骤的实例参数无效。');
  assert.equal(await h.store.submit(), undefined); assert.equal(h.submits(), 0);
});

test('structured refusal details locate the exact instance before any message parsing', () => {
  const nodes = [action('a', { documentRoleId: 'model' }), action('b'), { instanceId: 'sub', kind: 'subworkflow', title: '子流程', ports: [] } as DesignWorkflowNode];
  const known = [{ instancePath: ['a'], node: nodes[0] }, { instancePath: ['b'], node: nodes[1] }, { instancePath: ['sub', 'x'], node: action('x', { documentRoleId: 'model' }) }, { instancePath: ['sub', 'y'], node: action('y') }] as never;
  // The message names another node; the structured field wins.
  assert.deepEqual(locateFailure('Node b has an invalid title.', nodes, [], known, { instancePath: ['sub', 'x'], portId: 'height' }), [['sub', 'x']]);
  assert.deepEqual(locateFailure('Expanded execution dependencies must be acyclic.', nodes, [], known, { instancePath: ['a'], instancePaths: [['a'], ['sub', 'x']] }), [['a'], ['sub', 'x']]);
  assert.deepEqual(locateFailure('Every native action needs an exact frozen document-role binding.', nodes, [], known, { instancePath: ['sub', 'zz'] }), [], 'an unknown structured path is not guessed');
  // Binding refusals name a role in its scope: the leaves that use it there.
  assert.deepEqual(locateFailure('Select one authorized document for role 模型.', nodes, [], known, { roleId: 'model', scopePath: ['sub'] }), [['sub', 'x']]);
  assert.deepEqual(locateFailure('Select one authorized document for role 模型.', nodes, [], known, { roleId: 'model', scopePath: [] }), [['a']]);
  assert.deepEqual(locateFailure('Select one authorized document for role 模型.', nodes, [], undefined, { roleId: 'model', scopePath: [] }), [['a']], 'without the expanded plan the root nodes are used');
  assert.deepEqual(locateFailure('Select one authorized document for role 其他.', nodes, [], known, { roleId: 'other', scopePath: ['sub'] }), [['sub']], 'a role without users points at its scope');
});

test('a service refusal with structured details is located on that instance in the launch panel', async t => {
  memoryStorage(t);
  const h = harness({ snapshot: snapshotOf({ nodes: [action('a', { documentRoleId: 'model' }), action('b', { documentRoleId: 'model' })] }), submit: async () => { throw new ApiFailure(409, { code: 'workflow_input_required', category: 'validation', message: 'A required input has no value.', retryPolicy: 'never', traceId: 't', details: { instancePath: ['b'], portId: 'height' } }); } });
  await h.store.open('wf', 'area'); h.store.setValue('height', '1');
  await h.store.submit();
  assert.deepEqual(h.store.state.panel?.failure?.paths, [['b']]);
});

test('a version-pinned card freezes and runs exactly its published version, separately from the draft', async t => {
  memoryStorage(t);
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const h = harness({ submit: async () => { await gate; } });
  await h.store.open('wf', 'area', 2);
  const freeze = h.calls.find(value => value.operation.startsWith('freezeDesignWorkflow') && value.operation !== 'freezeDesignWorkflowBindings')!;
  assert.equal(freeze.operation, 'freezeDesignWorkflowVersion'); assert.deepEqual(freeze.params, { id: 'wf', version: '2' });
  assert.deepEqual(Object.keys(freeze.body as object), ['clientRequestId']);
  assert.equal(h.store.state.panel?.version, 2); assert.equal(h.store.state.panel?.snapshot?.sourceVersion, 2);
  assert.equal(h.store.state.panel?.title, '立面流程 · v2');
  h.store.setValue('height', '3000');
  const running = h.store.submit();
  assert.equal(h.store.isSubmitting('area', 'wf', 2), true); assert.equal(h.store.isSubmitting('area', 'wf'), false, 'the draft launch is a different request');
  release(); const accepted = await running;
  assert.equal(accepted?.workflowRunId, 'run-1'); assert.equal(bodies(h.calls)[0]!.snapshotId, 'snap-v');
  const task = h.state.areas[0]!.placements.find(value => value.resourceRef.kind === 'task');
  assert.deepEqual(task?.position, { x: 440, y: 600 }, 'the task card sits beside the version card');
  await h.store.refreeze();
  const freezes = h.calls.filter(value => value.operation === 'freezeDesignWorkflowVersion').map(value => (value.body as { clientRequestId: string }).clientRequestId);
  assert.equal(new Set(freezes).size, 1, 'refreezing the same version replays one request identity');
});

test('a refused version freeze is located on the nodes of that version', async t => {
  memoryStorage(t);
  const h = harness({ freeze: () => { throw new ApiFailure(400, { code: 'workflow_input_required', category: 'validation', message: 'Required input is neither bound nor publicly exposed.', retryPolicy: 'never', traceId: 't', details: { instancePath: ['y'], portId: 'in' } }); } });
  await h.store.open('wf', 'area', 2);
  assert.equal(h.store.state.panel?.phase, 'failed');
  assert.deepEqual(h.store.state.panel?.failure?.paths, [['y']], 'the version (x, y) is read, not the draft (a)');
  assert.equal(h.submits(), 0);
});

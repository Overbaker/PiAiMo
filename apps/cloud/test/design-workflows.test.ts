// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Actor } from '../src/auth.js';
import { DesignResourceGraph } from '../src/design-workflows/resource-graph.js';
import { DesignWorkflows } from '../src/design-workflows/service.js';
import type { PortSchema, WorkflowNode, WorkflowRelation } from '../src/design-workflows/model.js';
import { validateWorkflow } from '../src/design-workflows/validation.js';
import { Store, CloudError } from '../src/store.js';
import type { CompiledWorkflow } from '../src/design-workflows/compile.js';

const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: 'session', csrfToken: 'csrf' };
const schema: PortSchema = { dataType: 'geometry', representation: 'mesh', unit: 'm', coordinateSystem: 'project', collection: 'tree', treeDepth: 2, schemaVersion: 'geometry.v1' };
const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
const action = (instanceId: string, input = true, output = true): WorkflowNode => ({ instanceId, kind: 'action', title: instanceId, ports: [...(input ? [{ portId: 'in', direction: 'input' as const, schema }] : []), ...(output ? [{ portId: 'out', direction: 'output' as const, schema }] : [])] });
const relation = (relationId: string, kind: WorkflowRelation['kind'], source: string, target: string): WorkflowRelation => ({ relationId, kind, source: { nodeId: source, ...(kind === 'data_binding' ? { portId: 'out' } : {}) }, target: { nodeId: target, ...(kind === 'data_binding' ? { portId: 'in' } : {}) } });

test('frozen instance projection commits with its snapshot and survives restart without following newer drafts', t => {
  const state = setup(t), flow = state.workflows.create(actor, 'project.one', 'Frozen graph');
  state.workflows.update(actor, flow.workflow.workflowId, { expectedRevision: 0, title: 'Frozen graph', nodes: [action('a'), action('b')], relations: [relation('data', 'data_binding', 'a', 'b')], publicPorts: [] });
  const put = state.store.put.bind(state.store);
  state.store.put = (bucket, key, value) => { if (bucket === 'design_workflow_snapshot') throw new Error('snapshot failure'); put(bucket, key, value); };
  try { assert.throws(() => state.workflows.freeze(actor, flow.workflow.workflowId, 1, 'freeze'), /snapshot failure/); }
  finally { state.store.put = put; }
  assert.equal(state.store.all('design_workflow_compiled').length, 0);
  assert.equal(state.store.all('design_workflow_snapshot').length, 0);
  const snapshot = state.workflows.freeze(actor, flow.workflow.workflowId, 1, 'freeze');
  const compiled = state.store.require<{ snapshotHash: string; compiled: CompiledWorkflow }>('design_workflow_compiled', snapshot.snapshotId);
  assert.equal(compiled.snapshotHash, snapshot.contentHash);
  assert.deepEqual(compiled.compiled.dependencies, [{ sourcePath: ['a'], targetPath: ['b'], kind: 'data_binding' }]);
  state.workflows.update(actor, flow.workflow.workflowId, { expectedRevision: 1, title: 'New graph', nodes: [action('new')], relations: [], publicPorts: [] });
  state.reopen();
  assert.deepEqual(state.workflows.freeze(actor, flow.workflow.workflowId, 1, 'freeze'), snapshot);
  assert.deepEqual(state.store.require('design_workflow_compiled', snapshot.snapshotId), compiled);
  const eventCount = state.workflows.events(actor, 'project.one').length;
  state.store.delete('design_workflow_compiled', snapshot.snapshotId); // Snapshot saved by an older service.
  assert.deepEqual(state.workflows.freeze(actor, flow.workflow.workflowId, 1, 'freeze'), snapshot);
  assert.deepEqual(state.store.require('design_workflow_compiled', snapshot.snapshotId), compiled);
  assert.equal(state.workflows.events(actor, 'project.one').length, eventCount);
});

function setup(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-design-workflow-')); let store = new Store(directory, true);
  const allowed = new Set(['project.one']);
  const authorize = (value: Actor, projectId: string) => { if (value.kind !== 'user' || value.principalId !== 'owner' || !allowed.has(projectId)) throw new CloudError(403, 'project_forbidden', 'auth', 'forbidden'); };
  let workflows = new DesignWorkflows(store, authorize), graph = new DesignResourceGraph(store, authorize);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const reopen = () => { store.close(); store = new Store(directory); workflows = new DesignWorkflows(store, authorize); graph = new DesignResourceGraph(store, authorize); return { store, workflows, graph }; };
  return { get store() { return store; }, get workflows() { return workflows; }, get graph() { return graph; }, reopen, allowed };
}

test('workflow identity, revision conflicts and frozen requests survive restart independently of board and discussion records', t => {
  const state = setup(t), created = state.workflows.create(actor, 'project.one', 'Facade options');
  state.store.put('board', 'presentation', { cards: [created.workflow.workflowId] }); state.store.put('conversation', 'discussion', { workflowId: created.workflow.workflowId });
  const draft = state.workflows.update(actor, created.workflow.workflowId, { expectedRevision: 0, title: 'Facade options', nodes: [action('source', false), action('result', true, false)], relations: [relation('bind', 'data_binding', 'source', 'result')], publicPorts: [] });
  assert.equal(draft.revision, 1);
  assert.throws(() => state.workflows.update(actor, created.workflow.workflowId, { expectedRevision: 0, title: 'stale', nodes: [], relations: [], publicPorts: [] }), denied('workflow_stale'));
  const frozen = state.workflows.freeze(actor, created.workflow.workflowId, 1, 'request.one');
  assert.deepEqual(state.workflows.events(actor, 'project.one').map(event => event.type), ['workflow_created', 'workflow_updated', 'workflow_frozen']);
  state.store.delete('board', 'presentation'); state.store.delete('conversation', 'discussion');
  const reopened = state.reopen(); assert.equal(reopened.workflows.read(actor, created.workflow.workflowId).draft.nodes.length, 2);
  assert.deepEqual(reopened.workflows.freeze(actor, created.workflow.workflowId, 1, 'request.one'), frozen);
  assert.equal(reopened.workflows.events(actor, 'project.one', 2)[0]!.type, 'workflow_frozen');
  reopened.workflows.update(actor, created.workflow.workflowId, { expectedRevision: 1, title: 'Facade changed', nodes: [action('source', false)], relations: [], publicPorts: [] });
  assert.deepEqual(reopened.workflows.freeze(actor, created.workflow.workflowId, 1, 'request.one'), frozen);
  assert.throws(() => reopened.workflows.freeze(actor, created.workflow.workflowId, 2, 'request.one'), denied('workflow_request_conflict'));
  assert.throws(() => reopened.workflows.read(actor, 'missing'), denied('not_found'));
  state.allowed.delete('project.one'); assert.throws(() => reopened.workflows.read(actor, created.workflow.workflowId), denied('project_forbidden'));
});

test('published subworkflows pin immutable versions and repeated instances retain distinct values', t => {
  const { workflows } = setup(t), child = workflows.create(actor, 'project.one', 'Panel generator');
  workflows.update(actor, child.workflow.workflowId, { expectedRevision: 0, title: 'Panel generator', nodes: [action('panel')], relations: [], publicPorts: [{ portId: 'geometry_in', title: 'Geometry', direction: 'input', target: { nodeId: 'panel', portId: 'in' }, schema }, { portId: 'geometry_out', title: 'Geometry', direction: 'output', target: { nodeId: 'panel', portId: 'out' }, schema }] });
  const childV1 = workflows.publish(actor, child.workflow.workflowId, 1);
  const parent = workflows.create(actor, 'project.one', 'Facade pipeline');
  const nodes: WorkflowNode[] = ['left', 'right'].map((instanceId, index) => ({ instanceId, kind: 'subworkflow', title: instanceId, workflowRef: { workflowId: child.workflow.workflowId, version: childV1.version }, ports: [], parameters: { spacing: index + 1 } }));
  workflows.update(actor, parent.workflow.workflowId, { expectedRevision: 0, title: 'Facade pipeline', nodes, relations: [], publicPorts: [] });
  const parentV1 = workflows.publish(actor, parent.workflow.workflowId, 1);
  assert.equal(workflows.validate(actor, parent.workflow.workflowId).expandedNodeCount, 4);
  assert.deepEqual(parentV1.nodes.map(node => node.parameters?.spacing), [1, 2]);
  workflows.update(actor, child.workflow.workflowId, { expectedRevision: 1, title: 'Panel generator v2', nodes: [action('panel')], relations: [], publicPorts: [{ portId: 'geometry_in', title: 'Geometry', direction: 'input', target: { nodeId: 'panel', portId: 'in' }, schema }, { portId: 'geometry_out', title: 'Geometry', direction: 'output', target: { nodeId: 'panel', portId: 'out' }, schema }] });
  workflows.publish(actor, child.workflow.workflowId, 2);
  assert.deepEqual(workflows.version(actor, { workflowId: parent.workflow.workflowId, version: 1 }), parentV1);
  assert.ok(parentV1.nodes.every(node => node.workflowRef?.version === 1));
});

test('typed relations reject authored provenance, containment and execution cycles, incompatible units and Data Tree shapes', t => {
  const { workflows } = setup(t), workflow = workflows.create(actor, 'project.one', 'Validation');
  const base = { expectedRevision: 0, title: 'Validation', nodes: [action('a'), action('b')], publicPorts: [] };
  assert.throws(() => workflows.update(actor, workflow.workflow.workflowId, { ...base, relations: [relation('ab', 'contains', 'a', 'b'), relation('ba', 'contains', 'b', 'a')] }), denied('workflow_containment_cycle'));
  assert.throws(() => workflows.update(actor, workflow.workflow.workflowId, { ...base, relations: [relation('ab', 'depends_on', 'a', 'b'), relation('ba', 'depends_on', 'b', 'a')] }), denied('workflow_execution_cycle'));
  assert.throws(() => workflows.update(actor, workflow.workflow.workflowId, { ...base, relations: [relation('history', 'derived_from', 'a', 'b')] }), denied('workflow_provenance_read_only'));
  const millimetres: PortSchema = { ...schema, unit: 'mm' }, wrongTree: PortSchema = { ...schema, treeDepth: 1 }, wrongCoordinates: PortSchema = { ...schema, coordinateSystem: 'world' };
  for (const incompatible of [millimetres, wrongTree, wrongCoordinates]) {
    const target = action('b'); target.ports = target.ports.map(port => port.direction === 'input' ? { ...port, schema: incompatible } : port);
    assert.throws(() => workflows.update(actor, workflow.workflow.workflowId, { ...base, nodes: [action('a'), target], relations: [relation('bind', 'data_binding', 'a', 'b')] }), denied('workflow_binding_incompatible'));
  }
  const saved = workflows.update(actor, workflow.workflow.workflowId, { ...base, relations: [relation('ref1', 'references', 'a', 'b'), relation('ref2', 'references', 'b', 'a'), relation('nav1', 'navigates_to', 'a', 'b'), relation('nav2', 'navigates_to', 'b', 'a')] });
  assert.equal(saved.relations.length, 4);
});

test('nested expansion has stable instance paths and enforces depth and node bounds', t => {
  const { workflows } = setup(t), leaf = workflows.create(actor, 'project.one', 'Leaf');
  workflows.update(actor, leaf.workflow.workflowId, { expectedRevision: 0, title: 'Leaf', nodes: [action('work')], relations: [], publicPorts: [] }); const leafVersion = workflows.publish(actor, leaf.workflow.workflowId, 1);
  const branch = workflows.create(actor, 'project.one', 'Branch');
  workflows.update(actor, branch.workflow.workflowId, { expectedRevision: 0, title: 'Branch', nodes: [{ instanceId: 'leaf', kind: 'subworkflow', title: 'Leaf', workflowRef: { workflowId: leaf.workflow.workflowId, version: leafVersion.version }, ports: [] }], relations: [], publicPorts: [] }); const branchVersion = workflows.publish(actor, branch.workflow.workflowId, 1);
  const root = workflows.create(actor, 'project.one', 'Root');
  workflows.update(actor, root.workflow.workflowId, { expectedRevision: 0, title: 'Root', nodes: [{ instanceId: 'branch', kind: 'subworkflow', title: 'Branch', workflowRef: { workflowId: branch.workflow.workflowId, version: branchVersion.version }, ports: [] }], relations: [], publicPorts: [] });
  assert.deepEqual(workflows.validate(actor, root.workflow.workflowId).instancePaths, ['branch', 'branch/leaf', 'branch/leaf/work']);
  const draft = workflows.read(actor, root.workflow.workflowId).draft;
  const versions = new Map([[`${branchVersion.workflowId}:${branchVersion.version}`, branchVersion], [`${leafVersion.workflowId}:${leafVersion.version}`, leafVersion]]);
  const load = (ref: { workflowId: string; version: number }) => versions.get(`${ref.workflowId}:${ref.version}`)!;
  assert.throws(() => validateWorkflow(draft, load, { maxDepth: 2, maxNodes: 10 }), denied('workflow_depth_exceeded'));
  assert.throws(() => validateWorkflow(draft, load, { maxDepth: 10, maxNodes: 2 }), denied('workflow_nodes_exceeded'));
  const recursive = { ...leafVersion, workflowId: 'recursive', nodes: [{ instanceId: 'self', kind: 'subworkflow' as const, title: 'Self', workflowRef: { workflowId: 'recursive', version: 1 }, ports: [] }] };
  assert.throws(() => validateWorkflow(recursive, () => recursive), denied('workflow_recursive'));
});

test('resource graph permits reference/navigation cycles, rejects containment cycles and protects provenance', t => {
  const { graph, workflows, store } = setup(t);
  for (const value of [['a', 'artifact'], ['b', 'workflow'], ['c', 'analysis']] as const) graph.create(actor, 'project.one', value[1], value[0].toUpperCase(), value[0]);
  graph.relate(actor, 'project.one', { relationId: 'a-b', kind: 'references', sourceResourceId: 'a', targetResourceId: 'b' });
  graph.relate(actor, 'project.one', { relationId: 'b-a', kind: 'references', sourceResourceId: 'b', targetResourceId: 'a' });
  graph.relate(actor, 'project.one', { relationId: 'nav-a-b', kind: 'navigates_to', sourceResourceId: 'a', targetResourceId: 'b' });
  graph.relate(actor, 'project.one', { relationId: 'nav-b-a', kind: 'navigates_to', sourceResourceId: 'b', targetResourceId: 'a' });
  graph.relate(actor, 'project.one', { relationId: 'contains-a-b', kind: 'contains', sourceResourceId: 'a', targetResourceId: 'b' });
  assert.throws(() => graph.relate(actor, 'project.one', { relationId: 'contains-b-a', kind: 'contains', sourceResourceId: 'b', targetResourceId: 'a' }), denied('resource_containment_cycle'));
  assert.throws(() => graph.recordProvenance(actor, 'project.one', 'a', 'c', 'execution.one'), denied('provenance_evidence_required'));
  store.put('execution', 'execution.one', { submit: { projectId: 'project.one', inputBindings: [{ artifactRef: { artifactId: 'a', version: 1 } }] }, snapshot: { artifactRefs: [{ artifactId: 'c', version: 1 }] } });
  assert.throws(() => graph.recordProvenance(actor, 'project.one', 'a', 'c', 'execution.one'), denied('provenance_evidence_required'), 'unversioned legacy resources cannot infer exact content from matching IDs');
  const workflow = workflows.create(actor, 'project.one', 'Projected'); workflows.update(actor, workflow.workflow.workflowId, { expectedRevision: 0, title: 'Projected', nodes: [action('a'), action('b')], relations: [relation('data', 'data_binding', 'a', 'b'), relation('note', 'references', 'a', 'b')], publicPorts: [] });
  const version = workflows.publish(actor, workflow.workflow.workflowId, 1), projected = graph.projectWorkflowVersion(actor, { workflowId: version.workflowId, version: version.version });
  assert.deepEqual(projected.map(value => value.kind), ['data_binding']);
});

test('workflow state and durable events commit together; forged relation kinds cannot bypass runtime checks', t => {
  const { store, workflows, graph } = setup(t);
  const originalPut = store.put.bind(store);
  store.put = (bucket, key, value) => { if (bucket === 'design_workflow_event') throw new Error('event failure'); originalPut(bucket, key, value); };
  try { assert.throws(() => workflows.create(actor, 'project.one', 'Rolled back'), /event failure/); }
  finally { store.put = originalPut; }
  assert.equal(workflows.list(actor, 'project.one').length, 0);
  assert.equal(workflows.events(actor, 'project.one').length, 0);
  graph.create(actor, 'project.one', 'artifact', 'A', 'a'); graph.create(actor, 'project.one', 'artifact', 'B', 'b');
  assert.throws(() => graph.relate(actor, 'project.one', { kind: 'derived_from', sourceResourceId: 'a', targetResourceId: 'b' } as never), denied('workflow_invalid_contract'));
  assert.throws(() => graph.relate(actor, 'project.one', { kind: 'references', relationId: 'deleted', expectedRevision: 2, sourceResourceId: 'a', targetResourceId: 'b' }), denied('relation_stale'));
  assert.equal(graph.list(actor, 'project.one').relations.length, 0);
});

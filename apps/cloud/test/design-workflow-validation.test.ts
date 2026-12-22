// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateWorkflow } from '../src/design-workflows/validation.js';
import { CloudError } from '../src/store.js';
import type { WorkflowDefinition, WorkflowVersion, PortSchema, WorkflowPort } from '../src/design-workflows/model.js';

const schema: PortSchema = { dataType: 'geometry', schemaVersion: 'v1', collection: 'single', unit: 'm', coordinateSystem: 'site' };
const port = (portId: string, direction: 'input' | 'output'): WorkflowPort => ({ portId, direction, schema });
const base: WorkflowDefinition = { workflowId: 'root', projectId: 'project', title: 'Root', nodes: [], relations: [], publicPorts: [] };
const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
const noChild = (): never => { throw new Error('Should not fetch child'); };

test('document role references cannot cross workflow scope or claim a mismatched native scope', () => {
  const role = { roleId: 'model', title: 'Model', targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, use: 'edit' as const, requiredOperations: [] };
  const draft: WorkflowDefinition = { ...base, documentRoles: [role], nodes: [{ instanceId: 'edit', kind: 'action', title: 'Edit', ports: [], documentRoleId: 'model' }] };
  assert.doesNotThrow(() => validateWorkflow(draft, noChild));
  assert.throws(() => validateWorkflow({ ...draft, documentRoles: [] }, noChild), denied('workflow_role_invalid'));
  assert.throws(() => validateWorkflow({ ...draft, documentRoles: [role, role] }, noChild), denied('workflow_role_invalid'));
  assert.throws(() => validateWorkflow({ ...draft, documentRoles: [{ ...role, scope: 'GhDocument' }] }, noChild), denied('workflow_role_invalid'));
});
const child = (split: boolean): WorkflowVersion => ({ workflowId: 'child', projectId: 'project', version: 1, sourceRevision: 1, title: 'Child', contentHash: 'sha256:' + 'a'.repeat(64), publishedAt: '2026-09-21T00:00:00.000Z', nodes: split ? [{ instanceId: 'producer', kind: 'action', title: 'Producer', ports: [port('out', 'output')] }, { instanceId: 'consumer', kind: 'action', title: 'Consumer', ports: [port('in', 'input')] }] : [{ instanceId: 'work', kind: 'action', title: 'Work', ports: [port('in', 'input'), port('out', 'output')] }], relations: [], publicPorts: [{ portId: 'input', title: 'Input', direction: 'input', schema, target: { nodeId: split ? 'consumer' : 'work', portId: 'in' } }, { portId: 'output', title: 'Output', direction: 'output', schema, target: { nodeId: split ? 'producer' : 'work', portId: 'out' } }] });

test('cross-level bindings resolve public ports to the exact nested instances before cycle detection', () => {
  const draft: WorkflowDefinition = { ...base, nodes: ['left', 'right'].map(instanceId => ({ instanceId, title: instanceId, kind: 'subworkflow', ports: [], workflowRef: { workflowId: 'child', version: 1 } })), relations: [{ relationId: 'ab', kind: 'data_binding', source: { nodeId: 'left', portId: 'output' }, target: { nodeId: 'right', portId: 'input' } }, { relationId: 'ba', kind: 'data_binding', source: { nodeId: 'right', portId: 'output' }, target: { nodeId: 'left', portId: 'input' } }] };
  const result = validateWorkflow(draft, () => child(true));
  assert.deepEqual(result.executableRelations, [{ kind: 'data_binding', sourcePath: 'left/producer', targetPath: 'right/consumer' }, { kind: 'data_binding', sourcePath: 'right/producer', targetPath: 'left/consumer' }]);
  assert.throws(() => validateWorkflow(draft, () => child(false)), denied('workflow_execution_cycle'));
});

test('required inputs and duplicate drivers are rejected while published external inputs remain valid', () => {
  const draft: WorkflowDefinition = { ...structuredClone(base), nodes: [{ instanceId: 'target', kind: 'action', title: 'Target', ports: [{ ...port('in', 'input'), required: true }] }] };
  assert.throws(() => validateWorkflow(draft, noChild), denied('workflow_input_required'));
  draft.publicPorts.push({ portId: 'public', title: 'Input', direction: 'input', target: { nodeId: 'target', portId: 'in' }, schema });
  assert.doesNotThrow(() => validateWorkflow(draft, noChild));
  draft.nodes[0]!.parameters = { in: 'fixed' };
  assert.throws(() => validateWorkflow(draft, noChild), denied('workflow_input_duplicate'));
});

test('malformed runtime input cannot exploit TypeScript-only kinds or unknown properties', () => {
  for (const node of [{ instanceId: 'x', kind: 'unregistered', title: 'X', ports: [] }, { instanceId: 'x', kind: 'action', title: 'X', ports: [], secret: true }, { instanceId: 'x', kind: 'action', title: 'X', ports: [{ ...port('p', 'input'), direction: 'both' }] }]) {
    assert.throws(() => validateWorkflow({ ...base, nodes: [node] } as unknown as WorkflowDefinition, noChild), denied('workflow_invalid_contract'));
  }
});

test('a long acyclic sequence validates iteratively without stack overflow', () => {
  const nodes: WorkflowDefinition['nodes'] = Array.from({ length: 2000 }, (_, i) => ({ instanceId: 'n' + i, kind: 'action', title: 'N ' + i, ports: [] }));
  const relations: WorkflowDefinition['relations'] = nodes.slice(1).map((node, i) => ({ relationId: 'e' + i, kind: 'depends_on', source: { nodeId: nodes[i]!.instanceId }, target: { nodeId: node.instanceId } }));
  assert.equal(validateWorkflow({ ...base, nodes, relations }, noChild).expandedNodeCount, 2000);
});

const details = (run: () => unknown) => { try { run(); } catch (error) { assert.ok(error instanceof CloudError); assert.ok(error.error.details, `${error.error.code} carries details`); return { code: error.error.code, ...error.error.details }; } return assert.fail('expected a refusal'); };

test('refusals name the exact expanded instance path, port and scope in structured details', () => {
  // Required input deep inside a subworkflow instance: path is the leaf, not a message fragment.
  const nested: WorkflowVersion = { ...child(false), publicPorts: [child(false).publicPorts[1]!], nodes: [{ instanceId: 'work', kind: 'action', title: 'Work', ports: [{ ...port('in', 'input'), required: true }, port('out', 'output')] }] };
  const draft: WorkflowDefinition = { ...base, nodes: [{ instanceId: 'outer', title: 'Outer', kind: 'subworkflow', ports: [], workflowRef: { workflowId: 'child', version: 1 } }] };
  assert.deepEqual(details(() => validateWorkflow(draft, () => nested)), { code: 'workflow_input_required', instancePath: ['outer', 'work'], portId: 'in' });

  const root: WorkflowDefinition = { ...structuredClone(base), nodes: [{ instanceId: 'target', kind: 'action', title: 'Target', ports: [{ ...port('in', 'input'), required: true }], parameters: { in: 'fixed' } }], publicPorts: [{ portId: 'public', title: 'Input', direction: 'input', target: { nodeId: 'target', portId: 'in' }, schema }] };
  assert.deepEqual(details(() => validateWorkflow(root, noChild)), { code: 'workflow_input_duplicate', instancePath: ['target'], portId: 'in' });

  const incompatible: WorkflowDefinition = { ...structuredClone(base), nodes: [{ instanceId: 'target', kind: 'action', title: 'Target', ports: [port('in', 'input')] }], publicPorts: [{ portId: 'public', title: 'Input', direction: 'output', target: { nodeId: 'target', portId: 'in' }, schema }] };
  assert.deepEqual(details(() => validateWorkflow(incompatible, noChild)), { code: 'workflow_public_port_incompatible', scopePath: [], portId: 'public', instancePath: ['target'] });

  // An execution cycle across two subworkflow instances names exactly the leaves on the cycle, not the downstream tail.
  const cyclic: WorkflowDefinition = { ...base, nodes: [...['left', 'right'].map(instanceId => ({ instanceId, title: instanceId, kind: 'subworkflow' as const, ports: [], workflowRef: { workflowId: 'child', version: 1 } })), { instanceId: 'tail', kind: 'action', title: 'Tail', ports: [] }], relations: [{ relationId: 'ab', kind: 'data_binding', source: { nodeId: 'left', portId: 'output' }, target: { nodeId: 'right', portId: 'input' } }, { relationId: 'ba', kind: 'data_binding', source: { nodeId: 'right', portId: 'output' }, target: { nodeId: 'left', portId: 'input' } }, { relationId: 'rt', kind: 'depends_on', source: { nodeId: 'right' }, target: { nodeId: 'tail' } }] };
  assert.deepEqual(details(() => validateWorkflow(cyclic, () => child(false))), { code: 'workflow_execution_cycle', instancePath: ['left', 'work'], instancePaths: [['left', 'work'], ['right', 'work']] });
});

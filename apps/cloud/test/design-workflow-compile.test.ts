// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileWorkflow } from '../src/design-workflows/compile.js';
import type { WorkflowDefinition, WorkflowVersion } from '../src/design-workflows/model.js';

test('compiled instances retain nested port identity, tree shape and distinct literal sources', () => {
  const schema = { dataType: 'number', collection: 'tree' as const, treeDepth: 2, schemaVersion: 'v1', unit: 'm' };
  const child: WorkflowVersion = { workflowId: 'child', projectId: 'project', title: 'Child', version: 1, sourceRevision: 1, contentHash: 'sha256:' + 'a'.repeat(64), publishedAt: '2026-09-21T00:00:00Z', nodes: [{ instanceId: 'leaf', kind: 'action', title: 'Leaf', ports: [{ portId: 'in', direction: 'input', schema, required: true }, { portId: 'out', direction: 'output', schema }] }], relations: [], publicPorts: [{ portId: 'input', title: 'Input', direction: 'input', schema, target: { nodeId: 'leaf', portId: 'in' } }, { portId: 'output', title: 'Output', direction: 'output', schema, target: { nodeId: 'leaf', portId: 'out' } }] };
  const definition: WorkflowDefinition = { workflowId: 'root', projectId: 'project', title: 'Root', nodes: [{ instanceId: 'a', title: 'A', kind: 'subworkflow', ports: [], workflowRef: { workflowId: 'child', version: 1 }, parameters: { input: [[10], [20]], wrapperOption: 'kept' } }, { instanceId: 'b', title: 'B', kind: 'subworkflow', ports: [], workflowRef: { workflowId: 'child', version: 1 } }], relations: [{ relationId: 'data', kind: 'data_binding', source: { nodeId: 'a', portId: 'output' }, target: { nodeId: 'b', portId: 'input' } }, { relationId: 'ref', kind: 'references', source: { nodeId: 'b' }, target: { nodeId: 'a' } }], publicPorts: [{ portId: 'result', title: 'Result', direction: 'output', schema, target: { nodeId: 'b', portId: 'output' } }] };
  let loads = 0;
  const compiled = compileWorkflow(definition, () => { loads++; return child; });
  assert.equal(loads, 1);
  assert.deepEqual(compiled.instances.map(value => value.instancePath), [['a'], ['a', 'leaf'], ['b'], ['b', 'leaf']]);
  assert.deepEqual(compiled.dependencies, [{ sourcePath: ['a', 'leaf'], targetPath: ['b', 'leaf'], kind: 'data_binding' }]);
  assert.deepEqual(compiled.bindings[0]!.source.instancePath, ['a', 'leaf']);
  assert.equal(compiled.bindings[0]!.target.port.portId, 'in');
  assert.deepEqual(compiled.bindings[0]!.target.port.schema, schema);
  assert.deepEqual(compiled.literals, [{ target: { instancePath: ['a', 'leaf'], port: child.nodes[0]!.ports[0] }, value: [[10], [20]] }]);
  assert.deepEqual(compiled.publicPorts[0]!.endpoint.instancePath, ['b', 'leaf']);
  assert.equal(compiled.instances[0]!.node.parameters!.wrapperOption, 'kept');
  child.nodes[0]!.title = 'Later external mutation'; definition.nodes[0]!.parameters!.input = 30;
  assert.equal(compiled.versions[0]!.nodes[0]!.title, 'Leaf');
  assert.deepEqual(compiled.literals[0]!.value, [[10], [20]]);
});

test('compilation preserves public input slots and rejects invalid graphs instead of partially projecting them', () => {
  const schema = { dataType: 'number', collection: 'single' as const, schemaVersion: 'v1' };
  const definition: WorkflowDefinition = { workflowId: 'root', projectId: 'project', title: 'Root', nodes: [{ instanceId: 'node', title: 'Node', kind: 'action', ports: [{ portId: 'value', direction: 'input', schema, required: true }] }], relations: [], publicPorts: [{ portId: 'input', title: 'Input', direction: 'input', schema, target: { nodeId: 'node', portId: 'value' } }] };
  const load = (): never => { throw Error('No subworkflow expected'); };
  assert.equal(compileWorkflow(definition, load).publicPorts[0]!.endpoint.port.required, true);
  definition.publicPorts = [];
  assert.throws(() => compileWorkflow(definition, load), /Required input/);
});

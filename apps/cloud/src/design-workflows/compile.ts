// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { JsonObject, DesignDocumentRole } from '@aimo/contracts';
import type { WorkflowDefinition, WorkflowNode, WorkflowPort, WorkflowVersion, WorkflowVersionRef } from './model.js';
import { validateWorkflow } from './validation.js';

export interface CompiledEndpoint { instancePath: string[]; port: WorkflowPort }
export interface CompiledWorkflow {
  documentRoles: Array<{ instancePath: string[]; role: DesignDocumentRole }>;
  instances: Array<{ instancePath: string[]; node: WorkflowNode }>;
  dependencies: Array<{ sourcePath: string[]; targetPath: string[]; kind: 'data_binding' | 'depends_on' }>;
  bindings: Array<{ source: CompiledEndpoint; target: CompiledEndpoint }>;
  literals: Array<{ target: CompiledEndpoint; value: JsonObject[string] }>;
  publicPorts: Array<{ portId: string; title: string; direction: 'input' | 'output'; endpoint: CompiledEndpoint }>;
  versions: WorkflowVersion[];
}

/** Immutable instance projection, not a scheduler. Validation owns the graph rules and limits. */
export function compileWorkflow(definition: WorkflowDefinition, load: (ref: WorkflowVersionRef) => WorkflowVersion): CompiledWorkflow {
  const versions = new Map<string, WorkflowVersion>();
  const exact = (ref: WorkflowVersionRef): WorkflowVersion => {
    const key = JSON.stringify([ref.workflowId, ref.version]);
    if (!versions.has(key)) versions.set(key, structuredClone(load(ref)));
    return versions.get(key)!;
  };
  const validated = validateWorkflow(definition, exact);
  const result: CompiledWorkflow = { documentRoles: [], instances: [], dependencies: validated.executableRelations.map(edge => ({ sourcePath: edge.sourcePath.split('/'), targetPath: edge.targetPath.split('/'), kind: edge.kind })), bindings: [], literals: [], publicPorts: [], versions: [] };
  type Interface = { inputs: Map<string, CompiledEndpoint>; outputs: Map<string, CompiledEndpoint> };
  const expand = (current: WorkflowDefinition, prefix: string[]): Interface => {
    const nodes = new Map<string, Interface>();
    for (const role of current.documentRoles ?? []) result.documentRoles.push({ instancePath: [...prefix], role: structuredClone(role) });
    for (const node of current.nodes) {
      const path = [...prefix, node.instanceId];
      result.instances.push({ instancePath: path, node: structuredClone(node) });
      const ports: Interface = node.workflowRef ? expand(exact(node.workflowRef), path) : { inputs: new Map(), outputs: new Map() };
      if (!node.workflowRef) for (const port of node.ports) (port.direction === 'input' ? ports.inputs : ports.outputs).set(port.portId, { instancePath: path, port: structuredClone(port) });
      nodes.set(node.instanceId, ports);
      // Non-port wrapper/module parameters remain on the exact instance; port values resolve to leaves.
      for (const [name, value] of Object.entries(node.parameters ?? {})) {
        const target = ports.inputs.get(name);
        if (target) result.literals.push({ target: structuredClone(target), value: structuredClone(value) });
      }
    }
    for (const relation of current.relations) if (relation.kind === 'data_binding') {
      result.bindings.push({ source: structuredClone(nodes.get(relation.source.nodeId)!.outputs.get(relation.source.portId!)!), target: structuredClone(nodes.get(relation.target.nodeId)!.inputs.get(relation.target.portId!)!) });
    }
    const surface: Interface = { inputs: new Map(), outputs: new Map() };
    for (const port of current.publicPorts) {
      const endpoints = nodes.get(port.target.nodeId)!;
      const endpoint = (port.direction === 'input' ? endpoints.inputs : endpoints.outputs).get(port.target.portId)!;
      (port.direction === 'input' ? surface.inputs : surface.outputs).set(port.portId, endpoint);
      if (!prefix.length) result.publicPorts.push({ portId: port.portId, title: port.title, direction: port.direction, endpoint: structuredClone(endpoint) });
    }
    return surface;
  };
  expand(definition, []);
  result.versions = [...versions.values()].map(value => structuredClone(value));
  return result;
}

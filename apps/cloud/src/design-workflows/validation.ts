// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson, designNodePrimitive } from '@aimo/contracts';
import { fail } from '../store.js';
import { checked } from './inputs.js';
import type { PortSchema, WorkflowDraft, WorkflowNode, WorkflowPort, WorkflowValidation, WorkflowVersion } from './model.js';

const stableId = /^[A-Za-z0-9._:-]{1,128}$/;
const requireId = (value: string, label: string): void => { if (typeof value !== 'string' || !stableId.test(value)) fail(400, 'workflow_id_invalid', 'validation', `${label} must be a stable identifier.`); };

function nodePorts(node: WorkflowNode, load: (ref: { workflowId: string; version: number }) => WorkflowVersion): WorkflowPort[] {
  if (node.kind !== 'subworkflow') return node.ports;
  if (!node.workflowRef) fail(400, 'workflow_reference_required', 'validation', `Subworkflow ${node.instanceId} requires an exact version.`);
  const child = load(node.workflowRef);
  return child.publicPorts.map(port => ({ portId: port.portId, direction: port.direction, schema: structuredClone(port.schema) }));
}

function schemaValid(schema: PortSchema): boolean {
  return !!schema && stableId.test(schema.dataType) && stableId.test(schema.schemaVersion)
    && ['single', 'list', 'tree'].includes(schema.collection)
    && (schema.collection === 'tree' ? Number.isSafeInteger(schema.treeDepth) && (schema.treeDepth ?? -1) >= 1 : schema.treeDepth === undefined)
    && [schema.representation, schema.unit, schema.coordinateSystem].every(value => value === undefined || typeof value === 'string' && value.length > 0 && value.length <= 128);
}

export function validatePorts(ports: WorkflowPort[]): void {
  const ids = new Set<string>();
  for (const port of ports) {
    checked('DesignWorkflowPort', port);
    if (ids.has(port.portId) || !schemaValid(port.schema)) fail(400, 'workflow_port_invalid', 'validation', 'Ports must have unique identities and valid schemas.');
    ids.add(port.portId);
  }
}

export function schemasCompatible(source: PortSchema, target: PortSchema): boolean {
  return canonicalJson(source) === canonicalJson(target);
}

const splitPath = (path: string): string[] => path.split('/');

/** Nodes on or between cycles: what remains of the unsettled nodes after peeling their sources and sinks. */
function cycleNodes(edges: Array<[string, string]>, remaining: Set<string>): string[] {
  const inner = [...new Set(edges.filter(([source, target]) => remaining.has(source) && remaining.has(target)).map(edge => JSON.stringify(edge)))].map(edge => JSON.parse(edge) as [string, string]);
  const into = new Map<string, number>(), out = new Map<string, number>(), next = new Map<string, string[]>(), previous = new Map<string, string[]>();
  for (const node of remaining) { into.set(node, 0); out.set(node, 0); }
  for (const [source, target] of inner) {
    out.set(source, out.get(source)! + 1); into.set(target, into.get(target)! + 1);
    if (!next.has(source)) next.set(source, []);
    if (!previous.has(target)) previous.set(target, []);
    next.get(source)!.push(target); previous.get(target)!.push(source);
  }
  const live = new Set(remaining), queue = [...remaining].filter(node => !into.get(node) || !out.get(node));
  while (queue.length) {
    const node = queue.pop()!;
    if (!live.delete(node)) continue;
    for (const target of next.get(node) ?? []) if (live.has(target)) { into.set(target, into.get(target)! - 1); if (!into.get(target)) queue.push(target); }
    for (const source of previous.get(node) ?? []) if (live.has(source)) { out.set(source, out.get(source)! - 1); if (!out.get(source)) queue.push(source); }
  }
  return [...live];
}

function rejectCycle(edges: Array<[string, string]>, code: string, message: string, located = false): void {
  const next = new Map<string, Set<string>>(), degrees = new Map<string, number>();
  for (const [source, target] of edges) {
    if (!degrees.has(source)) degrees.set(source, 0);
    if (!degrees.has(target)) degrees.set(target, 0);
    const children = next.get(source) ?? new Set<string>();
    if (!children.has(target)) { children.add(target); degrees.set(target, degrees.get(target)! + 1); }
    next.set(source, children);
  }
  const ready = [...degrees].filter(([, count]) => count === 0).map(([node]) => node);
  let cursor = 0;
  while (cursor < ready.length) for (const child of next.get(ready[cursor++]!) ?? []) {
    const count = degrees.get(child)! - 1; degrees.set(child, count); if (!count) ready.push(child);
  }
  if (cursor === degrees.size) return;
  if (!located) fail(400, code, 'validation', message);
  const settled = new Set(ready), involved = cycleNodes(edges, new Set([...degrees.keys()].filter(node => !settled.has(node)))).sort().slice(0, 64);
  fail(400, code, 'validation', message, involved.length ? { instancePath: splitPath(involved[0]!), instancePaths: involved.map(splitPath) } : undefined);
}

function validateLocal(draft: Pick<WorkflowDraft, 'workflowId' | 'projectId' | 'title' | 'nodes' | 'relations' | 'publicPorts' | 'documentRoles'>, load: (ref: { workflowId: string; version: number }) => WorkflowVersion, scope: string[] = []): Map<string, WorkflowPort[]> {
  checked('DesignWorkflowDefinition', { workflowId: draft.workflowId, projectId: draft.projectId, title: draft.title, nodes: draft.nodes, relations: draft.relations, publicPorts: draft.publicPorts, ...(draft.documentRoles ? { documentRoles: draft.documentRoles } : {}) });
  requireId(draft.workflowId, 'workflowId'); requireId(draft.projectId, 'projectId');
  if (!draft.title.trim() || draft.title.length > 160) fail(400, 'workflow_title_invalid', 'validation', 'Workflow title must contain 1 to 160 characters.');
  const nodes = new Map<string, WorkflowNode>(), ports = new Map<string, WorkflowPort[]>();
  const roles = new Set<string>();
  for (const role of draft.documentRoles ?? []) {
    if (roles.has(role.roleId) || !role.title.trim()) fail(400, 'workflow_role_invalid', 'validation', 'Document roles need unique identities and readable titles.');
    roles.add(role.roleId);
    const scopes = role.targetKind === 'Rhino' ? ['Host', 'RhinoDocument'] : role.targetKind === 'Grasshopper' ? ['Host', 'GhDocument', 'GhComponent'] : ['RevitDocument'];
    if (!scopes.includes(role.scope)) fail(400, 'workflow_role_invalid', 'validation', 'Document role scope does not match its software.');
    if (new Set(role.requiredOperations.map(operation => canonicalJson([operation.name, operation.version]))).size !== role.requiredOperations.length) fail(400, 'workflow_role_invalid', 'validation', 'Required operation identities must be unique.');
  }
  for (const node of draft.nodes) {
    if (node.documentRoleId && (!roles.has(node.documentRoleId) || node.kind === 'subworkflow')) fail(400, 'workflow_role_invalid', 'validation', 'A leaf must reference a document role in its own workflow scope.');
    // Nodes present as file resources or operations; legacy kinds are operation subtypes and keep their meaning.
    if (node.primitive !== undefined && node.primitive !== designNodePrimitive(node.kind)) fail(400, 'workflow_node_primitive_invalid', 'validation', `Node ${node.instanceId} primitive does not match its kind.`);
    requireId(node.instanceId, 'instanceId'); if (nodes.has(node.instanceId)) fail(400, 'workflow_node_duplicate', 'validation', 'Workflow instance IDs must be unique.');
    if (!node.title.trim() || node.title.length > 160) fail(400, 'workflow_node_invalid', 'validation', `Node ${node.instanceId} has an invalid title.`);
    const refs = [node.moduleRef, node.workflowRef, node.resourceRef].filter(Boolean).length;
    if (node.kind === 'subworkflow' ? !node.workflowRef || refs !== 1 : node.kind === 'module' ? !node.moduleRef || refs !== 1 : node.kind === 'resource' ? !node.resourceRef || refs !== 1 : refs !== 0) fail(400, 'workflow_node_reference_invalid', 'validation', `Node ${node.instanceId} has an invalid resource reference.`);
    if (node.moduleRef && (!stableId.test(node.moduleRef.moduleId) || !Number.isSafeInteger(node.moduleRef.version) || node.moduleRef.version < 1)) fail(400, 'workflow_node_reference_invalid', 'validation', `Module ${node.instanceId} must pin an exact positive version.`);
    if (node.resourceRef && (!stableId.test(node.resourceRef.resourceId) || node.resourceRef.version !== undefined && (!Number.isSafeInteger(node.resourceRef.version) || node.resourceRef.version < 1))) fail(400, 'workflow_node_reference_invalid', 'validation', `Resource ${node.instanceId} has an invalid reference.`);
    if (node.workflowRef) {
      if (!stableId.test(node.workflowRef.workflowId) || !Number.isSafeInteger(node.workflowRef.version) || node.workflowRef.version < 1) fail(400, 'workflow_node_reference_invalid', 'validation', `Subworkflow ${node.instanceId} must pin an exact positive version.`);
      if (load(node.workflowRef).projectId !== draft.projectId) fail(403, 'workflow_subworkflow_forbidden', 'auth', 'Subworkflows must belong to the same authorized project.');
    }
    const effective = nodePorts(node, load), ids = new Set<string>();
    for (const port of effective) { requireId(port.portId, 'portId'); if (ids.has(port.portId) || !schemaValid(port.schema)) fail(400, 'workflow_port_invalid', 'validation', `Node ${node.instanceId} has an invalid or duplicate port.`); ids.add(port.portId); }
    nodes.set(node.instanceId, node); ports.set(node.instanceId, effective);
  }
  const relations = new Set<string>(), contains: Array<[string, string]> = [];
  for (const relation of draft.relations) {
    requireId(relation.relationId, 'relationId'); if (relations.has(relation.relationId)) fail(400, 'workflow_relation_duplicate', 'validation', 'Workflow relation IDs must be unique.'); relations.add(relation.relationId);
    if (relation.kind === 'derived_from') fail(400, 'workflow_provenance_read_only', 'validation', 'Provenance is recorded from execution evidence and cannot be authored.');
    const source = nodes.get(relation.source.nodeId), target = nodes.get(relation.target.nodeId);
    if (!source || !target) fail(400, 'workflow_relation_endpoint_missing', 'validation', `Relation ${relation.relationId} refers to a missing node.`);
    if (relation.kind === 'data_binding') {
      if (!relation.source.portId || !relation.target.portId) fail(400, 'workflow_binding_port_required', 'validation', 'Data bindings require source and target ports.');
      const from = ports.get(source.instanceId)!.find(port => port.portId === relation.source.portId && port.direction === 'output');
      const to = ports.get(target.instanceId)!.find(port => port.portId === relation.target.portId && port.direction === 'input');
      if (!from || !to || !schemasCompatible(from.schema, to.schema)) fail(400, 'workflow_binding_incompatible', 'validation', `Relation ${relation.relationId} has incompatible typed ports.`);
    } else {
      if (relation.source.portId || relation.target.portId) fail(400, 'workflow_relation_port_invalid', 'validation', `Relation ${relation.relationId} does not accept ports.`);
      if (relation.kind === 'contains') contains.push([source.instanceId, target.instanceId]);
    }
  }
  rejectCycle(contains, 'workflow_containment_cycle', 'Workflow containment must be acyclic.');
  // The executable cycle check happens after public ports are resolved to leaf instances.
  const publicIds = new Set<string>();
  for (const port of draft.publicPorts) {
    requireId(port.portId, 'public port'); if (publicIds.has(port.portId) || !schemaValid(port.schema)) fail(400, 'workflow_public_port_invalid', 'validation', 'Workflow public ports must be unique and valid.'); publicIds.add(port.portId);
    const internal = ports.get(port.target.nodeId)?.find(value => value.portId === port.target.portId);
    if (!internal || internal.direction !== port.direction || !schemasCompatible(internal.schema, port.schema)) fail(400, 'workflow_public_port_incompatible', 'validation', 'A public port must map to a compatible internal port with the same direction.', { scopePath: [...scope], portId: port.portId, ...(nodes.has(port.target.nodeId) ? { instancePath: [...scope, port.target.nodeId] } : {}) });
  }
  return ports;
}

export function validateWorkflow(draft: Pick<WorkflowDraft, 'workflowId' | 'projectId' | 'title' | 'nodes' | 'relations' | 'publicPorts' | 'documentRoles'>, load: (ref: { workflowId: string; version: number }) => WorkflowVersion, limits = { maxDepth: 16, maxNodes: 2_000 }): WorkflowValidation {
  if (!Number.isSafeInteger(limits.maxDepth) || limits.maxDepth < 1 || limits.maxDepth > 64 || !Number.isSafeInteger(limits.maxNodes) || limits.maxNodes < 1 || limits.maxNodes > 10_000) fail(500, 'workflow_limits_invalid', 'validation', 'Workflow validation limits are invalid.');
  type BoundPort = { path: string; port: WorkflowPort };
  type Expansion = { inputs: Map<string, BoundPort>; outputs: Map<string, BoundPort>; leaves: string[] };
  const paths: string[] = [], executableRelations: WorkflowValidation['executableRelations'] = [];
  const consumed = new Set<string>(), required = new Set<string>(), versions = new Map<string, WorkflowVersion>();
  const keyOf = (port: BoundPort): string => canonicalJson([port.path, port.port.portId]);
  // Structured location of a refused input: its expanded instance path and port.
  const where = (key: string) => { const [path, portId] = JSON.parse(key) as [string, string]; return { instancePath: splitPath(path), portId }; };
  const fetch = (ref: { workflowId: string; version: number }): WorkflowVersion => {
    const key = canonicalJson(ref); let version = versions.get(key);
    if (!version) {
      version = checked<WorkflowVersion>('DesignWorkflowVersion', load(ref));
      if (version.projectId !== draft.projectId || version.workflowId !== ref.workflowId || version.version !== ref.version) fail(403, 'workflow_subworkflow_forbidden', 'auth', 'Subworkflow does not match the authorized exact reference.');
      versions.set(key, version);
    }
    return version;
  };
  const addEdge = (sourcePath: string, targetPath: string, kind: 'data_binding' | 'depends_on'): void => {
    if (executableRelations.length >= 32_000) fail(400, 'workflow_edges_exceeded', 'validation', 'Expanded workflow exceeds the dependency limit.');
    executableRelations.push({ sourcePath, targetPath, kind });
  };
  let expandedNodeCount = 0;
  const expand = (current: typeof draft, prefix: string, ancestors: string[], depth: number): Expansion => {
    if (depth > limits.maxDepth) fail(400, 'workflow_depth_exceeded', 'validation', `Workflow nesting exceeds ${limits.maxDepth} levels.`);
    if (ancestors.includes(current.workflowId)) fail(400, 'workflow_recursive', 'validation', 'Recursive workflow containment is not supported.');
    validateLocal(current, fetch, prefix ? splitPath(prefix) : []);
    const nodePath = new Map(current.nodes.map(node => [node.instanceId, prefix ? `${prefix}/${node.instanceId}` : node.instanceId]));
    const expansions = new Map<string, Expansion>();
    for (const node of current.nodes) {
      const path = nodePath.get(node.instanceId)!; paths.push(path);
      if (++expandedNodeCount > limits.maxNodes) fail(400, 'workflow_nodes_exceeded', 'validation', `Expanded workflow exceeds ${limits.maxNodes} nodes.`);
      if (node.kind === 'subworkflow') {
        const child = fetch(node.workflowRef!);
        expansions.set(node.instanceId, expand(child, path, [...ancestors, current.workflowId], depth + 1));
      } else {
        const expansion: Expansion = { inputs: new Map(), outputs: new Map(), leaves: [path] };
        for (const port of node.ports) {
          const bound = { path, port }; (port.direction === 'input' ? expansion.inputs : expansion.outputs).set(port.portId, bound);
          if (port.direction === 'input' && port.required) required.add(keyOf(bound));
        }
        expansions.set(node.instanceId, expansion);
      }
      for (const key of Object.keys(node.parameters ?? {})) {
        const input = expansions.get(node.instanceId)!.inputs.get(key);
        if (input) {
          if (consumed.has(keyOf(input))) fail(400, 'workflow_input_duplicate', 'validation', 'Input already has a value source.', where(keyOf(input)));
          consumed.add(keyOf(input));
        }
      }
    }
    for (const relation of current.relations) {
      const source = expansions.get(relation.source.nodeId)!, target = expansions.get(relation.target.nodeId)!;
      if (relation.kind === 'data_binding') {
        const from = source.outputs.get(relation.source.portId!)!, to = target.inputs.get(relation.target.portId!)!;
        if (consumed.has(keyOf(to))) fail(400, 'workflow_input_duplicate', 'validation', 'An input port can only have one value source.', where(keyOf(to)));
        consumed.add(keyOf(to)); addEdge(from.path, to.path, 'data_binding');
      } else if (relation.kind === 'depends_on') for (const from of source.leaves) for (const to of target.leaves) addEdge(from, to, 'depends_on');
    }
    const result: Expansion = { inputs: new Map(), outputs: new Map(), leaves: [...expansions.values()].flatMap(expansion => expansion.leaves) };
    for (const port of current.publicPorts) {
      const target = expansions.get(port.target.nodeId)!;
      const internal = (port.direction === 'input' ? target.inputs : target.outputs).get(port.target.portId)!;
      (port.direction === 'input' ? result.inputs : result.outputs).set(port.portId, internal);
    }
    return result;
  };
  const root = expand(draft, '', [], 1);
  for (const input of root.inputs.values()) {
    if (consumed.has(keyOf(input))) fail(400, 'workflow_input_duplicate', 'validation', 'An exposed input also has an internal value source.', where(keyOf(input)));
    consumed.add(keyOf(input));
  }
  for (const key of required) if (!consumed.has(key)) fail(400, 'workflow_input_required', 'validation', 'Required input is neither bound nor publicly exposed.', where(key));
  rejectCycle(executableRelations.map(edge => [edge.sourcePath, edge.targetPath]), 'workflow_execution_cycle', 'Expanded execution dependencies must be acyclic.', true);
  return { expandedNodeCount, instancePaths: paths, executableRelations };
}

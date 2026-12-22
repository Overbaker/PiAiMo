// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { canonicalJson, type FrozenWorkflow, type WorkflowNode } from '@aimo/host-api';
export function orderedNodes(nodes: readonly WorkflowNode[]): WorkflowNode[] {
  if (!nodes.length || nodes.length > 64) throw new Error('workflow_node_limit');
  const byId = new Map(nodes.map(node => [node.id, node]));
  if (byId.size !== nodes.length || nodes.some(node => !node.id || !node.target || !node.contract)) throw new Error('workflow_node_invalid');
  const ordered: WorkflowNode[] = [], visiting = new Set<string>(), visited = new Set<string>();
  const visit = (id: string) => {
    const node = byId.get(id);
    if (!node || visiting.has(id)) throw new Error('workflow_dag_invalid');
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of node.dependencies) visit(dependency);
    visiting.delete(id); visited.add(id); ordered.push(structuredClone(node));
  };
  for (const node of nodes) visit(node.id);
  return ordered;
}
export function scheduleGraph(frozen: FrozenWorkflow): WorkflowNode[] {
  const ordered = orderedNodes(frozen.nodes), writers = new Map<string, string>();
  for (const node of ordered) {
    if (node.effects !== 'writes_host') continue;
    const previous = writers.get(node.target);
    if (previous && !node.dependencies.includes(previous)) node.dependencies.push(previous);
    writers.set(node.target, node.id);
  }
  return ordered;
}
export const frozenIdentity = (frozen: FrozenWorkflow) => canonicalJson(frozen);

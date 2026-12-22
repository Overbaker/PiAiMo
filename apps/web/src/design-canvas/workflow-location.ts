// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { workflowLocationText } from './workflow-location.text.js';
import type { DesignResourceLink, DesignResolvedResourceLink } from '@aimo/contracts/web';
import type { CanvasFlowView } from './controller.js';

export type CanvasWorkflowPath = Array<{ id: string; instanceId: string; title: string; view: CanvasFlowView }>;
export interface WorkflowLinkReader {
  resolve(link: DesignResourceLink): Promise<DesignResolvedResourceLink>;
  workflow(id: string, version?: number): Promise<CanvasFlowView>;
}

/** Resolve all levels before changing the visible canvas. No mutation or execution. */
export async function resolveCanvasWorkflowLink(reader: WorkflowLinkReader, link: DesignResourceLink, rootInstanceId: string, enterWorkflow = false): Promise<{ path: CanvasWorkflowPath; selected?: string }> {
  const resolved = await reader.resolve(link);
  if (resolved.kind !== 'workflow' || resolved.projectId !== link.projectId || resolved.resourceId !== link.resourceId) throw new Error(workflowLocationText.wrongProject);
  const root = await reader.workflow(resolved.resourceId, resolved.version);
  if (resolved.version === undefined && root.draft.revision !== resolved.draftRevision) throw new Error(workflowLocationText.draftChanged);
  const path: CanvasWorkflowPath = [{ id: resolved.resourceId, instanceId: rootInstanceId, title: root.workflow.title, view: root }];
  let current = root;
  for (const ancestor of resolved.ancestors) {
    const node = current.draft.nodes.find(value => value.instanceId === ancestor.instanceId);
    if (!node?.workflowRef || node.workflowRef.workflowId !== ancestor.workflowRef.workflowId || node.workflowRef.version !== ancestor.workflowRef.version) throw new Error(workflowLocationText.hierarchyChanged);
    current = await reader.workflow(node.workflowRef.workflowId, node.workflowRef.version);
    path.push({ id: node.workflowRef.workflowId, instanceId: node.instanceId, title: `${node.title} · ${current.workflow.title}`, view: current });
  }
  const selected = resolved.instancePath.at(-1);
  if (selected && !current.draft.nodes.some(node => node.instanceId === selected)) throw new Error(workflowLocationText.nodeMissing);
  if (enterWorkflow && selected) {
    const node = current.draft.nodes.find(value => value.instanceId === selected)!;
    if (!node.workflowRef) throw new Error(workflowLocationText.notSubworkflow);
    const child = await reader.workflow(node.workflowRef.workflowId, node.workflowRef.version);
    path.push({ id: node.workflowRef.workflowId, instanceId: node.instanceId, title: `${node.title} · ${child.workflow.title}`, view: child });
    return { path };
  }
  return { path, ...(selected ? { selected } : {}) };
}
